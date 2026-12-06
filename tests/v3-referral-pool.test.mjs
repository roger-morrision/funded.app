import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {Keypair,PublicKey} from '@solana/web3.js';
import {automationRecipients,referralPoolBalance,referralPoolWallet,selectReferralPoolClaim,
  REFERRAL_POOL_MINTS,REFERRAL_POOL_CLAIMS} from '../server/v3-referral-pool.mjs';
import {automaticV3Actions} from '../server/automatic-v3-actions.mjs';
import {batchedAutomaticV3Actions} from '../server/automatic-v3-batch-actions.mjs';
import {createV3ReferralPoolClaimRoutes} from '../server/routes/v3-referral-pool-claims.mjs';
import {deriveMintAutomationV3} from '../mint-automation-v3.js';

const addr=()=>Keypair.generate().publicKey.toBase58();
const sig=n=>String(n).repeat(88).slice(0,88).replace(/0/g,'1');
const poolKeypair=Keypair.generate(),pool=poolKeypair.publicKey.toBase58();
const operations=addr(),referrer=addr(),other=addr(),mint=addr(),creator=addr(),policy=addr(),programId=addr();
const baseEnv={FUNDED_V3_REFERRAL_POOL_ENABLED:'true',FUNDED_V3_REFERRAL_POOL_WALLET:pool,FUNDED_V3_OPERATIONS_RECIPIENT:operations,
  CORS_ORIGIN:'https://funded.vip'};

function automationInfo(recipients){
  const [,bump]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(mint).toBuffer()],new PublicKey(programId));
  const data=Buffer.concat([Buffer.from('668959b59cb1e7ba','hex'),...[mint,creator,policy,...recipients].map(value=>new PublicKey(value).toBuffer()),Buffer.from([bump])]);
  return {owner:new PublicKey(programId),data};
}
const memoryStore=state=>({state,read:async()=>structuredClone(state),update:async mutator=>mutator(state)});
const sweep=(amount,extra={})=>({status:'finalized',balanceDeltaVerified:true,amount:String(amount),mint,signature:sig(9),...extra});
function pooledState({recordedAt=new Date().toISOString()}={}){
  const a=sig(2),b=sig(3);
  return {
    [REFERRAL_POOL_MINTS]:{[mint]:{mint,wallet:pool}},[REFERRAL_POOL_CLAIMS]:{},
    v3ReferralPoolSweep1:{[a]:sweep(300),[b]:sweep(200)},v3ReferralPoolSweep2:{[a]:sweep(50)},v3ReferralPoolSweep3:{[a]:sweep(25)},
    v3Settlements:{[a]:{mint,referralUpline:[referrer,other]},[b]:{mint,referralUpline:[referrer]}},
    collections:{[a]:{recordedAt},[b]:{recordedAt}},
  };
}

test('the referral pool wallet is a Devnet opt-in', () => {
  assert.equal(referralPoolWallet(baseEnv,'devnet'),pool);
  assert.equal(referralPoolWallet(baseEnv,'mainnet-beta'),null);
  assert.equal(referralPoolWallet({...baseEnv,FUNDED_V3_REFERRAL_POOL_ENABLED:'false'},'devnet'),null);
  assert.equal(referralPoolWallet({...baseEnv,FUNDED_V3_REFERRAL_POOL_WALLET:'not-a-key'},'devnet'),null);
});

test('only coins without an automation record, or with a pooled one, use the pool wallet', async () => {
  const input={programId,mint,creator,policy,upline:[referrer],env:baseEnv,cluster:'devnet'};
  const missing=await automationRecipients({...input,connection:{getAccountInfo:async()=>null}});
  assert.deepEqual(missing,{recipients:[operations,pool,pool,pool],pooled:true});
  const store=memoryStore({});
  const pooled=await automationRecipients({...input,store,connection:{getAccountInfo:async key=>{
    assert.equal(key.toBase58(),deriveMintAutomationV3(programId,mint).toBase58());return automationInfo([operations,pool,pool,pool]);}}});
  assert.equal(pooled.pooled,true);
  assert.equal(store.state[REFERRAL_POOL_MINTS][mint].wallet,pool);
  const legacyRecord=[operations,referrer,PublicKey.default.toBase58(),PublicKey.default.toBase58()];
  const legacy=await automationRecipients({...input,connection:{getAccountInfo:async()=>automationInfo(legacyRecord)}});
  assert.equal(legacy.pooled,false);
  assert.deepEqual(legacy.recipients.map(String),legacyRecord);
  const off=await automationRecipients({...input,env:{...baseEnv,FUNDED_V3_REFERRAL_POOL_ENABLED:'false'},connection:{getAccountInfo:async()=>null}});
  assert.equal(off.pooled,false);
});

test('pooled balances keep three levels per referrer and keep adding up without expiry', () => {
  const balance=referralPoolBalance(pooledState(),referrer);
  assert.equal(balance.claimableLamports,'500');
  assert.equal(referralPoolBalance(pooledState(),other).claimableLamports,'50');
  // Level 3 has no referrer: it stays with the app and nobody can claim it.
  assert.equal(balance.rows.some(row=>row.level===3),false);
  // Rewards a year old stay claimable even after the per-level 30-day rule took effect.
  process.env.FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT='2020-01-01T00:00:00Z';
  try{
    const old=new Date(Date.now()-365*86_400_000).toISOString();
    assert.equal(referralPoolBalance(pooledState({recordedAt:old}),referrer).claimableLamports,'500');
  }finally{delete process.env.FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT;}
  // A later fee collection adds to the same unclaimed balance.
  const grown=pooledState();
  grown.v3Settlements[sig(5)]={mint,referralUpline:[referrer]};
  grown.v3ReferralPoolSweep1[sig(5)]=sweep(1000);
  assert.equal(referralPoolBalance(grown,referrer).claimableLamports,'1500');
  assert.deepEqual(selectReferralPoolClaim(balance,250n).amountLamports,200n);
  assert.deepEqual(selectReferralPoolClaim(balance,10_000n).amountLamports,500n);
});

test('the planner sweeps pooled referral vaults as batches, even for one collection', () => {
  const source=sig(4);
  const state={[REFERRAL_POOL_MINTS]:{[mint]:{mint}},launches:{[mint]:{onchainVerified:true,cluster:'devnet'}},
    v3Settlements:{[source]:{mint,status:'finalized',allocationPlan:{status:'allocated-not-funded',protocol:{referralLamports:['30','20','0']}}}}};
  const actions=automaticV3Actions(state,'devnet',baseEnv).filter(item=>item.action.startsWith('referral-pool-'));
  assert.deepEqual(actions.map(item=>item.action),['referral-pool-1','referral-pool-2']);
  assert.deepEqual(automaticV3Actions(state,'devnet',{}).filter(item=>item.action.startsWith('referral-pool-')),[]);
  const batched=batchedAutomaticV3Actions(state,'devnet',baseEnv).filter(item=>item.action.startsWith('referral-pool-'));
  assert.deepEqual(batched,[{mint,action:'referral-pool-1',collectionSignatures:[source]},{mint,action:'referral-pool-2',collectionSignatures:[source]}]);
  state.v3ReferralPoolSweep1={[source]:sweep(30)};
  assert.deepEqual(automaticV3Actions(state,'devnet',baseEnv).filter(item=>item.action.startsWith('referral-pool-')).map(item=>item.action),['referral-pool-2']);
});

function claimHarness({state=pooledState(),poolLamports=10_000_000,sendPayout,reconcilePayout,payer=poolKeypair,env=baseEnv}={}){
  const store=memoryStore(state);
  const responses=[];
  const route=createV3ReferralPoolClaimRoutes({store,env,solanaCluster:'devnet',solanaRpcUrl:'http://rpc',
    referralSession:async()=>({wallet:referrer}),referralPayoutKeypair:()=>payer,
    connectionFactory:()=>({getBalance:async()=>poolLamports,getMinimumBalanceForRentExemption:async()=>890_880}),
    sendPayout,reconcilePayout,respond:(res,status,data)=>responses.push({status,data})});
  const claim=async()=>{await route({method:'POST',headers:{origin:'https://funded.vip'}},{},new URL('https://funded.vip/api/referral-pool/claim'));return responses.at(-1);};
  return {store,claim};
}
const proofFor=(signature,lamports)=>({signature,finalized:true,to:referrer,amountLamports:lamports,recipientDeltaLamports:lamports});

test('one claim pays every unclaimed pooled reward of the wallet', async () => {
  const sends=[];
  const {store,claim}=claimHarness({sendPayout:async({lamports,recipient,payer,onSigned})=>{
    sends.push({lamports,recipient:recipient.toBase58(),payer:payer.publicKey.toBase58()});
    await onSigned({signature:sig(7),from:pool});return proofFor(sig(7),lamports);}});
  const first=await claim();
  assert.equal(first.status,200);
  assert.deepEqual(sends,[{lamports:500,recipient:referrer,payer:pool}]);
  assert.equal(first.data.balance.paidLamports,'500');
  assert.equal(first.data.balance.claimableLamports,'0');
  const [saved]=Object.values(store.state[REFERRAL_POOL_CLAIMS]);
  assert.equal(saved.status,'paid');
  assert.equal(saved.pendingSignature,sig(7));
  const again=await claim();
  assert.equal(again.status,409);
  assert.equal(sends.length,1);
});

test('a claim that never signed is released; a signed one is only reconciled', async () => {
  const released=claimHarness({sendPayout:async()=>{throw Object.assign(new Error('Recipient needs rent.'),{safeToRetry:true});}});
  assert.equal((await released.claim()).status,409);
  assert.equal(Object.values(released.store.state[REFERRAL_POOL_CLAIMS])[0].status,'released');
  assert.equal(referralPoolBalance(released.store.state,referrer).claimableLamports,'500');

  let reconciled=0;
  const pending=claimHarness({
    sendPayout:async({onSigned})=>{await onSigned({signature:sig(8),from:pool});throw Object.assign(new Error('Finality unavailable.'),{pendingSignature:sig(8)});},
    reconcilePayout:async({signature,lamports})=>{reconciled++;assert.equal(signature,sig(8));return proofFor(signature,lamports);}});
  const first=await pending.claim();
  assert.equal(first.status,202);
  assert.equal(first.data.signature,sig(8));
  assert.equal(referralPoolBalance(pending.store.state,referrer).pendingLamports,'500');
  const second=await pending.claim();
  assert.equal(second.status,200);
  assert.equal(reconciled,1);
  assert.equal(second.data.claim.status,'paid');
});

test('a claim waits when the pool cannot cover it and refuses a foreign signer', async () => {
  let sent=false;
  const low=claimHarness({poolLamports:100,sendPayout:async()=>{sent=true;}});
  assert.equal((await low.claim()).status,503);
  assert.equal(sent,false);
  assert.deepEqual(low.store.state[REFERRAL_POOL_CLAIMS],{});
  const foreign=claimHarness({payer:Keypair.generate(),sendPayout:async()=>{sent=true;}});
  assert.equal((await foreign.claim()).status,503);
  assert.equal(sent,false);
});
