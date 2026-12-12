// Offline actual single/batch route selection. Shared-core signing/native proof
// behavior is exercised separately; the phase helper here is a trusted spy.
import test from'node:test';import assert from'node:assert/strict';import{Keypair}from'@solana/web3.js';import bs58 from'bs58';
import{v3AllocationPlan}from'../server/v3-allocation-plan.mjs';import{createV3RewardFundingRoutes}from'../server/routes/v3-reward-funding.mjs';import{createV3RecipientBatchRoutes}from'../server/routes/v3-recipient-batch-claims.mjs';
import { xPrefundingBankFixture } from './helpers/x-wallet-prefund-bank-fixture.mjs';
import { rewardAddresses } from '../server/automatic-reward-chain.mjs';
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
function fixture(count=1){
 const mint=key(3),programId=key(1),creator=key(34),wallet=key(38),authority={publicKey:Keypair.fromSeed(new Uint8Array(32).fill(33)).publicKey,remoteSign:async()=>assert.fail('No route authority signing.')},router=key(9);
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:creator,xUserId:'123',pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(authority.publicKey),protocolSplit:{}},feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:0,holderAirdropPercent:0,solClaimPercent:80},recipients:{xAccount:'@fixture'}}}};
 const sources=Array.from({length:count},(_,i)=>bs58.encode(new Uint8Array(64).fill(11+i))),proofs=new Map();let state={launches:{[mint]:launch},collections:{},v3Settlements:{}};
 sources.forEach((source,i)=>{const signature=bs58.encode(new Uint8Array(64).fill(22+i)),proof={cluster:'devnet',mint,programId,claimId:String(i+1).padStart(64,'0'),signature,expectedLamports:'1000',categoryLamports:['800','80','30','20','10','30','30'],position:{settledBeforeLamports:String(i*1000),settledAfterLamports:String((i+1)*1000),policySettledLamports:String(count*1000),creatorPoolBeforeLamports:String(i*800),creatorPoolAfterLamports:String((i+1)*800)}};proofs.set(signature,proof);
  const allocationPlan=v3AllocationPlan({launch,settlement:{...proof,collectionSignature:source,settlementSignature:signature}});state.collections[source]={mint,signature:source,cluster:'devnet',scope:'per-mint-v3',status:'collected',onchainVerified:true,attribution:'mint-verified',programId,claimId:proof.claimId,router,collectedLamports:'1000'};state.v3Settlements[source]={mint,cluster:'devnet',status:'finalized',collectionSignature:source,settlementSignature:signature,allocationPlan,referralUpline:[]};});
 const calls=[];let response,setup=0,vault=0,sends=0;const store={read:async()=>structuredClone(state),update:async fn=>{const next=structuredClone(state),r=await fn(next);state=next;return r;}};
 const options={store,solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',v3AuthorityKeypair:()=>authority,requireAuthorized:()=>true,body:async req=>req.internalInput,referralSession:async req=>req.internalSession,
  env:{FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),FUNDED_V3_OPERATIONS_RECIPIENT:key(35)},
  connectionFactory:()=>({}),verifyReadiness:async()=>({ready:true,configuredRouter:router,protectedPolicy:true}),loadSettlement:async args=>proofs.get(args.signature),
  rewardChainFactory:()=>({readiness:async()=>({constrainedPayouts:true}),ensureVault:async()=>{vault++;throw Error('App-funded vault must never run for X.');}}),initializeClaimAutomation:async()=>{setup++;throw Error('App-funded automation must never run for X.');},ensureAutomation:async()=>{setup++;},submitTransaction:async()=>{sends++;throw Error('No legacy funding send.');},
  xWalletPrefunding:async args=>{calls.push(args);return{status:202,data:{status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',phase:calls.length===1?'automation':'vault',walletApprovalId:'c'.repeat(64),feePayer:wallet,accountRentPayer:String(authority.publicKey)}};},respond:(_res,status,data)=>{response={status,data};}};
 return{mint,sources,wallet,options,calls,counts:()=>({setup,vault,sends}),response:()=>response};
}
test('internal single X funding forwards exact approval and immediately returns wallet-paid setup without app setup fallback',async()=>{
 const f=fixture(),route=createV3RewardFundingRoutes(f.options),input={mint:f.mint,collectionSignature:f.sources[0],action:'creator-reward-funding',claimFeePayer:f.wallet,claimFeePayerExpiresAt:Date.now()+60000,walletApprovalId:'a'.repeat(64),walletSignedTransaction:'OFFLINE_OPAQUE_SIGNED_INPUT'};
 await route({method:'POST',internalInput:input},{},new URL('http://internal/api/keeper/disburse-v3'));
 assert.equal(f.response().status,202);assert.equal(f.response().data.phase,'automation');assert.equal(f.calls.length,1);assert.equal(f.calls[0].input.walletApprovalId,input.walletApprovalId);assert.equal(f.calls[0].wallet,f.wallet);assert.deepEqual(f.counts(),{setup:0,vault:0,sends:0});
});
test('internal X batch returns each distinct202 phase directly and preserves approval ID without detached actor reuse',async()=>{
 const f=fixture(2),route=createV3RecipientBatchRoutes({...f.options,internalX:true});
 for(const walletApprovalId of['a'.repeat(64),'b'.repeat(64)]){const input={xUserId:'123',sources:f.sources,walletApprovalId,walletSignedTransaction:'OFFLINE_'+walletApprovalId};await route({method:'POST',internalSession:{wallet:f.wallet,expiresAt:Date.now()+60000},internalInput:input},{},new URL('http://internal/api/tokens/'+f.mint+'/v3-x-funding-batch'));assert.equal(f.response().status,202);}
 assert.deepEqual(f.calls.map(c=>c.input.walletApprovalId),['a'.repeat(64),'b'.repeat(64)]);assert.equal(f.response().data.phase,'vault');assert.deepEqual(f.counts(),{setup:0,vault:0,sends:0});assert(f.calls.every(c=>c.sources.length===2));
});
test('the internal X batch resumes its saved mixed-case native members and exact approval', async t => {
 const bank = xPrefundingBankFixture(t, {count:2, sourceStart:27});
 const canonical = bank.context.intent.sources.map(member => member.source);
 const requested = [...canonical].sort();
 assert.notDeepEqual(canonical, requested);
 let response;
 const route = createV3RecipientBatchRoutes({
  internalX:true, store:bank.store, solanaCluster:'devnet', solanaRpcUrl:'https://offline.invalid',
  v3AuthorityKeypair:() => bank.signer, referralSession:async req => req.internalSession,
  env:{FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true', FUNDED_V3_FEE_ROUTER_PROGRAM_ID:bank.context.programId,
   FUNDED_V3_PROGRAM_DATA_SHA256:bank.context.programDataSha256, FUNDED_V3_OPERATIONS_RECIPIENT:bank.options.operationsRecipient},
  connectionFactory:() => bank.connection, verifyReadiness:bank.options.verifyReadiness, loadSettlement:bank.loadSettlement,
  loadFunding:bank.options.loadFunding, rewardChainFactory:() => ({readiness:async () => ({constrainedPayouts:true})}),
  initializeClaimAutomation:async () => assert.fail('Fallback would replace the saved setup.'),
  respond:(_res,status,data) => {response = {status,data};},
 });
 const post = async (approval = {}, sources = requested) => {
  response = undefined;
  await route({method:'POST', internalSession:{wallet:bank.context.wallet, expiresAt:Date.now()+120_000},
   internalInput:{xUserId:'123', sources, ...approval}}, {},
  new URL(`http://internal/api/tokens/${bank.context.intent.mint}/v3-x-funding-batch`));
  return response;
 };
 const automation = await post();
 assert.equal(automation.status, 202);
 assert.equal(automation.data.phase, 'automation');
 const saved = (await bank.store.read()).v3CreatorRewardFunding;
 assert.deepEqual(saved[requested[0]].batch.sources.map(member => member.source), canonical);
 const resumed = await post({}, [requested[0]]);
 assert.equal(resumed.status, 202);
 assert.equal(resumed.data.walletApprovalId, automation.data.walletApprovalId);
 assert.equal(resumed.data.transaction, automation.data.transaction);
 assert.deepEqual((await bank.store.read()).v3CreatorRewardFunding, saved);
 let next = await post(bank.approve(resumed));
 for (const phase of ['vault', 'funding']) {
  assert.equal(next.status, 202);
  assert.equal(next.data.phase, phase);
  next = await post(bank.approve(next));
 }
 assert.equal(next.status, 200);
 assert.deepEqual(next.data.collections, canonical);
 assert.equal(bank.signs, 3);
 assert.equal(bank.sends, 3);
 for (const row of Object.values((await bank.store.read()).v3CreatorRewardFunding)) {
  assert.deepEqual(row.batch.sources.map(member => member.source), canonical);
  assert.equal(row.xWalletPreFunding.attempts.automation.walletApprovalId, automation.data.walletApprovalId);
 }
});
async function legacyBatchFixture() {
 const f = fixture(2);
 const {store, v3AuthorityKeypair} = f.options;
 const {mint, sources, wallet} = f;
 const programId = f.options.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID;
 const recipient = String(rewardAddresses({programId, authority:v3AuthorityKeypair().publicKey, mint}).vault);
 const state = await store.read();
 const members = sources.map(source => ({source, amount:state.v3Settlements[source].allocationPlan.creatorDirected.xLamports}));
 const amount = String(members.reduce((sum, member) => sum + BigInt(member.amount), 0n));
 const batch = {withdrawalId:'b'.repeat(64), totalAmount:amount, sources:members};
 const signature = bs58.encode(new Uint8Array(64).fill(81));
 await store.update(current => {
  current.v3CreatorRewardFunding = Object.fromEntries(members.map(item => [item.source, {
   mint, recipient, status:'verification-pending', category:0, signature, batch, amount:item.amount,
  }]));
 });
 const receipt = {mint, signature, amount, recipient, feePayer:wallet, feeLamports:10_000, balanceDeltaVerified:true, cluster:'devnet'};
 const post = async (loadFunding = async () => receipt) => {
  const route = createV3RecipientBatchRoutes({...f.options, internalX:true, loadFunding});
  await route({method:'POST', internalSession:{wallet, expiresAt:Date.now()+60_000}, internalInput:{xUserId:'123', sources:[]}}, {},
   new URL(`http://internal/api/tokens/${mint}/v3-x-funding-batch`));
  return f.response();
 };
 return {f, store, sources, receipt, post};
}

test('the internal batch can reconcile wallet-paid legacy funding without a native envelope', async () => {
 const {f, store, receipt, post} = await legacyBatchFixture();
 assert.equal((await post()).status, 200);
 for (const row of Object.values((await store.read()).v3CreatorRewardFunding)) {
  assert.equal(row.status, 'finalized');
  assert.equal(row.feePayer, f.wallet);
  assert.equal(row.signature, receipt.signature);
 }
 assert.deepEqual(f.counts(), {setup:0,vault:0,sends:0});
});

test('the internal legacy batch path preserves native markers recorded before or during receipt loading', async () => {
 for (const late of [false, true]) {
  const {f, store, sources, receipt, post} = await legacyBatchFixture();
  let expected;
  const retain = async () => {
   await store.update(current => Object.assign(current.v3CreatorRewardFunding[sources[1]], {
    xWalletPreFunding:null, xWalletFeeProofsHash:'retained-marker', signedTransaction:'retained-wire',
   }));
   expected = await store.read();
  };
  if (!late) await retain();
  let loads = 0;
  const result = await post(async () => {
   loads++;
   if (late) await retain();
   return receipt;
  });
  assert.equal(result.status, 409);
  assert.equal(loads, late ? 1 : 0);
  assert.deepEqual(await store.read(), expected);
  assert.deepEqual(f.counts(), {setup:0,vault:0,sends:0});
 }
});
test('ordinary public batch instance still cannot enter the private X funding route',async()=>{
 const f=fixture(2),route=createV3RecipientBatchRoutes(f.options);assert.equal(await route({method:'POST'},{},new URL('http://internal/api/tokens/'+f.mint+'/v3-x-funding-batch')),false);assert.equal(f.calls.length,0);assert.deepEqual(f.counts(),{setup:0,vault:0,sends:0});
});

test('fresh automatic X allocation cannot fall back to an authority-paid setup without receiving-wallet approval',async()=>{
 const f=fixture(),route=createV3RewardFundingRoutes(f.options);await route({method:'POST',internalInput:{mint:f.mint,collectionSignature:f.sources[0],action:'creator-reward-funding'}},{},new URL('http://internal/api/keeper/disburse-v3'));
 assert.equal(f.response().status,409);assert.equal(f.response().data.code,'X_WALLET_APPROVAL_REQUIRED');assert.equal(f.calls.length,0);assert.deepEqual(f.counts(),{setup:0,vault:0,sends:0});
});
