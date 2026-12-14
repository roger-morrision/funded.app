import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {CONFIGURED_DEVNET_PROGRAM as configured} from '../configured-devnet-program.js';
import {buildRewardManifest} from '../reward-merkle.js';
import {createAutomaticRewardChain,finalizedSend} from '../server/automatic-reward-chain.mjs';
import {finalizedSend as rawFinalizedSend} from '../server/reward-finalized-send.mjs';
import {createRewardScheduler} from '../server/reward-scheduler.mjs';
import {createDirectRewardRecorder} from '../server/direct-reward-scheduler.mjs';
import {createRewardFundingProcessor} from '../server/reward-funding-processor.mjs';
import {executeRewardPayout,finalizedPayoutAttempt} from '../server/reward-payout-journal.mjs';
import {executeBitmapPayoutBatch} from '../server/reward-bitmap-journal.mjs';
import {executeRewardExpiry} from '../server/reward-expiry-journal.mjs';
import {createXWalletCleanupGuard} from '../server/x-wallet-chain-actions.mjs';
import {rewardGenerationSources,requireGenerationRewardOriginal,requireGenerationRewardFundingEvidence} from '../server/devnet-generation-reward-boundary.mjs';
const authority=Keypair.fromSeed(new Uint8Array(32).fill(81)),mint=String(Keypair.fromSeed(new Uint8Array(32).fill(82)).publicKey),asset=String(Keypair.fromSeed(new Uint8Array(32).fill(83)).publicKey),wallet=String(Keypair.fromSeed(new Uint8Array(32).fill(84)).publicKey);
const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:[{recipient:wallet,amount:'100'}]});
const plan=()=>({id:'generation-reward-case',mint,asset:'SOL',kind:'holder',cluster:'devnet',manifest:structuredClone(manifest),status:'prepared',cutoffAt:100,payoutAt:200});
const denied=/generation|owned|source|permit/i;
function dependencies(){const calls={rpc:0,mutation:0,callback:0};const trap=type=>()=>{calls[type]++;throw Error('Unexpected reward '+type);};return{calls,store:{read:trap('mutation'),transaction:trap('mutation')},connection:new Proxy({},{get:()=>trap('rpc')}),generation:{requireSource:trap('callback'),assertCurrent:trap('callback')}};}

test('generation reward primitives refuse copied admission before setup funding payout expiry cleanup or recovery work',async()=>{
 for(const method of ['vault','cycle','leaf','bitmap','expiry','sol','token','cleanup']){
  const d=dependencies(),chain=createAutomaticRewardChain({connection:d.connection,programId:configured.programId,authority,expectedProgramDataSha256:configured.programDataSha256,generation:d.generation,store:d.store,rewardStore:d.store});
  const p=plan(),action={vault:()=>chain.ensureVault(mint),cycle:()=>chain.ensureCycle(p),leaf:()=>chain.submitLeaf(p,manifest.leaves[0],{store:d.store,recoveryOnly:true}),bitmap:()=>chain.submitLeaves({...p,receiptMode:'bitmap'},manifest.leaves,{store:d.store,recoveryOnly:true}),expiry:()=>chain.expireCycle(p,{store:d.store,recoveryOnly:true}),sol:()=>chain.fundSolVault({mint,amount:'1'}),token:()=>chain.fundTokenVault({mint,asset,amount:'1',decimals:6}),cleanup:()=>chain.cleanupReceipts(p)}[method];
  await assert.rejects(action(),denied,method);assert.deepEqual(d.calls,{rpc:0,mutation:0,callback:0},method);
 }
});

test('direct payout bitmap and expiry journals cannot bypass generation admission through saved originals or recovery-only mode',async()=>{
 for(const kind of ['payout','bitmap','expiry'])for(const recoveryOnly of [false,true]){
  const d=dependencies(),p=plan(),options={...d,store:d.store,plan:p,leaf:manifest.leaves[0],leaves:manifest.leaves,programId:configured.programId,currentAuthority:authority.publicKey,cluster:'devnet',expectedProgramDataSha256:configured.programDataSha256,recoveryOnly,prepareLeaf:()=>assert.fail(),send:()=>assert.fail(),submit:()=>assert.fail(),requireReady:()=>assert.fail()};
  const invoke=kind==='payout'?executeRewardPayout:kind==='bitmap'?executeBitmapPayoutBatch:executeRewardExpiry;
  if(kind==='bitmap')options.plan.receiptMode='bitmap';await assert.rejects(invoke(options),denied,kind);assert.deepEqual(d.calls,{rpc:0,mutation:0,callback:0},kind);
 }
});

test('scheduler validates source admission before saved payout recovery expiry snapshot acquisition or entitlement mutation',async()=>{
 for(const method of ['register','pool','direct','snapshot','prepare','capture','execute','tick']){
  const d=dependencies(),chain={cluster:'devnet',readiness:()=>{d.calls.callback++;throw Error('Unexpected scheduler readiness');},submitLeaf:()=>assert.fail(),expireCycle:()=>assert.fail()},scheduler=createRewardScheduler({store:d.store,indexer:{},chain,generation:d.generation,applicationStore:d.store});
  const input={id:'source-input',mint,asset:'SOL',kind:'creator',recipient:wallet,amount:'100',fundingSignature:'old-label',balanceDeltaVerified:true,fundedAt:100};
  const action={register:()=>scheduler.register({mint}),pool:()=>scheduler.recordFundedPool(input),direct:()=>scheduler.recordDirectFunded(input),snapshot:()=>scheduler.recordSnapshotAirdrop({...input,asset:mint,eligibilityMint:asset}),prepare:()=>scheduler.prepare(1000),capture:()=>scheduler.captureDue(1000),execute:()=>scheduler.execute(1000),tick:()=>scheduler.tick(1000)}[method];
  await assert.rejects(action(),denied,method);assert.deepEqual(d.calls,{rpc:0,mutation:0,callback:0},method);
 }
});

test('funding retry and direct-funded labels cannot lock requests or create generation entitlements',async()=>{
 const d=dependencies(),processor=createRewardFundingProcessor({store:d.store,generation:d.generation,applicationStore:d.store,chain:{readiness:()=>{d.calls.callback++;throw Error('Unexpected funding readiness');}},scheduler:{}});
 await assert.rejects(processor.processPending(),denied);assert.deepEqual(d.calls,{rpc:0,mutation:0,callback:0});
 const record=createDirectRewardRecorder({store:d.store,cluster:'devnet',requireUnits:String,generation:d.generation,applicationStore:d.store});
 await assert.rejects(record({id:'label',mint,asset,kind:'creator',recipient:wallet,amount:'1',fundingSignature:'caller-label',balanceDeltaVerified:true}),denied);assert.deepEqual(d.calls,{rpc:0,mutation:0,callback:0});
});

test('selected but uninitialized generation cannot fall through inactive reward primitives',async()=>{
 const names=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','SOLANA_CLUSTER','VITE_SOLANA_CLUSTER'],prior=Object.fromEntries(names.map(n=>[n,process.env[n]]));
 Object.assign(process.env,{FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet'});
 try{const d=dependencies(),chain=createAutomaticRewardChain({connection:d.connection,programId:configured.programId,authority,expectedProgramDataSha256:configured.programDataSha256});await assert.rejects(chain.ensureVault(mint),denied);assert.equal(d.calls.rpc,0);
  await assert.rejects(finalizedSend(d.connection,{},[authority],{cluster:'devnet',programId:configured.programId,expectedProgramDataSha256:configured.programDataSha256}),denied);assert.equal(d.calls.rpc,0);
  await assert.rejects(rawFinalizedSend(d.connection,{},[authority],{cluster:'devnet',programId:configured.programId,expectedProgramDataSha256:configured.programDataSha256,beforeBroadcast:()=>assert.fail()}),denied);assert.equal(d.calls.rpc,0);
 }finally{for(const n of names)if(prior[n]===undefined)delete process.env[n];else process.env[n]=prior[n];}
});

test('generation guards preserve inactive cleanup and historical native proof readers',async()=>{
 let cleaned=0;assert.equal(await createXWalletCleanupGuard(async()=>++cleaned)({kind:'holder',mint}),1);
 assert.equal(await finalizedPayoutAttempt({connection:{},plan:plan(),leaf:manifest.leaves[0],attempt:{}}),null);
 assert.equal(new PublicKey(asset).toBase58(),asset);
});

test('reward source enumeration preserves every explicit nested source and rejects malformed allocation rows',()=>{
 const other=String(Keypair.fromSeed(new Uint8Array(32).fill(85)).publicKey);
 assert.deepEqual(rewardGenerationSources({mint,asset,batch:{sources:[{mint:other,amount:'1'}]}}),[{kind:'protected-v3-launch',mint},{kind:'protected-v3-launch',mint:other}]);
 assert.deepEqual(rewardGenerationSources({mint,xClaim:{sources:[{source:{kind:'protected-v3-launch',mint:other},amount:'1'}]}}),[{kind:'protected-v3-launch',mint},{kind:'protected-v3-launch',mint:other}]);
 for(const rows of [[null],[{}],[{mint:'bad'}],[{source:{kind:'asset',mint:asset}}]])assert.throws(()=>rewardGenerationSources({mint,sources:rows}));
 assert.throws(()=>rewardGenerationSources({mint,sources:[{mint,source:{kind:'protected-v3-launch',mint:other}}]}));
 assert.deepEqual(rewardGenerationSources({mint,asset,sources:[{source:'native-receipt-signature',amount:'1'}]}),[{kind:'protected-v3-launch',mint}]);
});

test('generation reward status remains a read-only historical projection without mutation admission',async()=>{
 const state={schedules:{}},scheduler=createRewardScheduler({store:{transaction:async select=>select(state)},indexer:{},chain:{cluster:'devnet',readiness:async()=>({constrainedPayouts:false,reasons:['not admitted']})},generation:{}});
 const status=await scheduler.status(new Date(0));assert.deepEqual(status.schedules,[]);assert.equal(status.status,'unavailable');assert.deepEqual(state,{schedules:{}});
});

test('archive callbacks and caller funding labels grant no generation original or entitlement capability',()=>{
 for(const value of [undefined,{},Object.freeze({archived:true,beforeBroadcast:()=>{},transactionBase64:'AQ=='}),{balanceDeltaVerified:true,fundingSignature:'label'}]){
  assert.throws(()=>requireGenerationRewardOriginal(value),{code:'DEVNET_GENERATION_REWARD_ORIGINAL_UNSUPPORTED'});
  assert.throws(()=>requireGenerationRewardFundingEvidence(value),{code:'DEVNET_GENERATION_REWARD_FUNDING_UNSUPPORTED'});
 }
});
