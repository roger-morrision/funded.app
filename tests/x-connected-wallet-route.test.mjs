import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import {createV3XClaimRoutes} from '../server/routes/v3-x-claims.mjs';
import {xWalletRouteFixture} from './helpers/x-wallet-route-fixture.mjs';
import {xPrefundingBankFixture} from './helpers/x-wallet-prefund-bank-fixture.mjs';
import {createV3Routes} from '../server/routes/v3-routes.mjs';
import {createAutomaticRewardChain} from '../server/automatic-reward-chain.mjs';

test('single and batch X requests reject a changed or malformed receiving-wallet expectation before state or job work',async()=>{
 const wallet=String(Keypair.generate().publicKey),mint=String(Keypair.generate().publicKey);let reads=0,xReads=0,response;
 const route=createV3XClaimRoutes({store:{read:async()=>{reads++;throw Error('No state work before receiving-wallet check.');}},
  xSession:async()=>{xReads++;return{user:{id:'123'}};},referralSession:async()=>({wallet,expiresAt:Date.now()+60000}),
  solanaCluster:'devnet',env:{FUNDED_V3_X_CLAIMS_ENABLED:'true'},originAllowed:()=>true,
  body:async req=>req.input,respond:(_res,status,data)=>{response={status,data};}});
 for(const suffix of ['v3-x-claim/'+ '2'.repeat(88)+'/execute','v3-x-claim-batch/execute']){
  for(const expectedReceivingWallet of [String(Keypair.generate().publicKey),null,[],{},1,'']){
   response=null;xReads=0;
   await route({method:'POST',input:{expectedReceivingWallet}},{},new URL(`/api/tokens/${mint}/${suffix}`,'http://offline'));
   assert.equal(response?.status,409);assert.equal(response.data.code,'WALLET_CLAIM_CHANGED');assert.equal(reads,0);
   assert.equal(xReads,1,'A rejected batch must not enter the background claim job.');
  }
 }
});

test('X owner can bind a fresh claim to the authenticated connected wallet independently of the creator wallet',async t=>{
 const {f,store,post,setWallet}=await xWalletRouteFixture(t),other=String(Keypair.generate().publicKey),creator=String(f.wallet.publicKey);
 assert.notEqual(other,creator);setWallet(other);
 const result=await post({expectedReceivingWallet:other},{step:'prepare'});
 assert.equal(result.status,200);assert.equal(result.data.wallet,other);
 const state=await store.read(),claim=Object.values(state.v3XClaims)[0];
 assert.equal(Object.values(state.launches)[0].creatorWallet,creator);assert.equal(claim.wallet,other);assert.equal(claim.xUserId,'123');
 assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('rejected X wallet expectations leave no claim and a matching retry requests only the authenticated wallet approval',async t=>{
 const {f,store,rewardStore,post}=await xWalletRouteFixture(t),wallet=String(f.wallet.publicKey),other=String(Keypair.generate().publicKey);
 for(const batch of [false,true]){
  const response=await post({expectedReceivingWallet:other},{batch});
  assert.equal(response.status,409);assert.equal(response.data.code,'WALLET_CLAIM_CHANGED');
  assert.equal(Object.keys((await store.read()).v3XClaims||{}).length,0);assert.equal(Object.keys((await rewardStore.read()).schedules||{}).length,0);
 }
 const result=await post({expectedReceivingWallet:wallet},{batch:true});
 assert.equal(result.status,202);assert.equal(result.data.wallet,wallet);
 assert.equal(String(Transaction.from(Buffer.from(result.data.transaction,'base64')).feePayer),wallet);assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('a new connected wallet cannot rebind an existing X claim',async t=>{
 const {f,store,post,setWallet}=await xWalletRouteFixture(t),wallet=String(f.wallet.publicKey),other=String(Keypair.generate().publicKey);
 assert.equal((await post({expectedReceivingWallet:wallet},{step:'prepare'})).status,200);
 const snapshot=await store.read();setWallet(other);
 const result=await post({expectedReceivingWallet:other},{step:'prepare'});
 assert.equal(result.status,403);assert.deepEqual(await store.read(),snapshot);assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('invalid retained funding cannot bind or schedule a claim for a newly connected wallet',async t=>{
 const {f,store,rewardStore,post,setWallet}=await xWalletRouteFixture(t),other=String(Keypair.generate().publicKey);
 await store.update(state=>{Object.values(state.v3CreatorRewardFunding)[0].xWalletPreFunding={context:{},attempts:{}};});setWallet(other);
 const before=await store.read();
 for(const batch of [false,true]){
  const result=await post({expectedReceivingWallet:other},{batch,step:'prepare'});
  assert.equal(result.status,409);assert.equal(result.data.originalOnly,true);assert.deepEqual(await store.read(),before);
  assert.equal(Object.keys((await rewardStore.read()).schedules||{}).length,0);assert.equal(f.signs,0);assert.equal(f.sends,0);
 }
});

test('paid X entitlement stays consumed after the connected wallet changes',async t=>{
 const {f,store,post,setWallet}=await xWalletRouteFixture(t),wallet=String(f.wallet.publicKey);let result=await post({expectedReceivingWallet:wallet});
 for(let i=0;result.status===202&&i<4;i++){
  const tx=Transaction.from(Buffer.from(result.data.transaction,'base64'));tx.partialSign(f.wallet);
  result=await post({expectedReceivingWallet:wallet,walletApprovalId:result.data.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 }
 assert.equal(result.status,200);assert.equal(result.data.status,'paid');const before=await store.read(),sends=f.sends;
 const other=String(Keypair.generate().publicKey);setWallet(other);
 for(const batch of [false,true])assert([403,409].includes((await post({expectedReceivingWallet:other},{batch})).status));
 assert.deepEqual(await store.read(),before);assert.equal(f.sends,sends);assert.equal(Object.values(before.v3XClaims).length,1);
});

test('audited residual X prepare and verify preserve signed-wallet compatibility without ordinary-source fee lookup',async t=>{
 const {f,post}=await xWalletRouteFixture(t,{residual:true}),wallet=String(f.wallet.publicKey);
 for(const step of ['prepare','verify'])for(const input of [{},{expectedReceivingWallet:wallet}]){
  const result=await post(input,{step});assert.equal(result.status,200);assert.equal(result.data.wallet,wallet);assert.equal(result.data.amountLamports,'200000');
 }
 assert.equal(f.signs,0);assert.equal(f.sends,0);
});

async function mixedFundingFixture(t) {
 const old = xPrefundingBankFixture(t, {count:2, fundingIndex:0});
 const current = xPrefundingBankFixture(t, {count:2, fundingIndex:1, walletSeed:39});
 const {store} = old;
 const [olderSource] = old.context.intent.sources;
 const [freshSource] = current.context.intent.sources;
 let approval = await old.run();
 for (const phase of ['automation', 'vault', 'funding']) {
  assert.equal(approval.data.phase, phase);
  approval = await old.run(old.approve(approval));
 }
 assert.equal(approval.status, 200);
 const previousFunding = (await store.read()).v3CreatorRewardFunding[olderSource.source];

 current.useStore(store);
 for (const [address, account] of old.accounts) current.accounts.set(address, account);
 const {f:payout, rewardStore} = await xWalletRouteFixture(t);
 const {wallet, programId, programDataSha256:approvedHash, intent:{mint}} = current.context;
 payout.balances.set(wallet, 2_000_000_000);
 payout.rows.get(String(payout.a.vault)).lamports = 500_000;
 let signedIn = wallet, response, beforeReadiness;
 const authorityFallback = async () => assert.fail('No authority-paid fallback.');
 const route = createV3Routes({
  store, rewardStore, solanaCluster:'devnet', solanaRpcUrl:'https://offline.invalid',
  v3AuthorityKeypair:() => current.signer, connectionFactory:() => current.connection,
  xSession:async () => ({user:{id:'123'}}),
  referralSession:async () => ({wallet:signedIn, expiresAt:Date.now()+120_000}),
  requireAuthorized:() => true, originAllowed:() => true, body:async req => req.input,
  respond:(_res,status,data) => {response = {status,data};},
  env:{FUNDED_V3_X_CLAIMS_ENABLED:'true', FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',
   FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId, FUNDED_V3_PROGRAM_DATA_SHA256:approvedHash,
   FUNDED_V3_OPERATIONS_RECIPIENT:current.options.operationsRecipient},
  verifyReadiness:current.options.verifyReadiness, verifyPolicy:async () => ({verified:true, protectedPolicy:true}),
  loadSettlement:current.loadSettlement,
  loadFunding:args => (args.withdrawalId.toString('hex') === old.context.intent.fundingId ? old : current).options.loadFunding(args),
  initializeClaimAutomation:authorityFallback, submitTransaction:authorityFallback,
  rewardChainFactory:args => args.xWalletClaim ? createAutomaticRewardChain({...args, connection:payout.connection}) : {
   readiness:async () => {await beforeReadiness?.(); return {constrainedPayouts:true};}, ensureVault:authorityFallback,
  },
 });
 return {store,rewardStore,current,payout,wallet,old,olderSource:olderSource.source,freshSource:freshSource.source,previousFunding,
  setWallet:address => {signedIn = address;}, onReadiness:hook => {beforeReadiness = hook;},
  post:async (input = {}, expectedReceivingWallet = wallet) => {
   response = undefined;
   await route({method:'POST', input:{expectedReceivingWallet, ...input}}, {},
    new URL(`/api/tokens/${mint}/v3-x-claim-batch/execute`, 'http://offline'));
   return response;
  },
 };
}

function assertCombinedFundingApproval(result, wallet) {
 assert.equal(result.status, 202, JSON.stringify(result.data));
 assert.equal(result.data.step, 'x-funding');
 assert.equal(result.data.phase, 'funding');
 assert.equal(result.data.outerClaimGrossRewardLamports, '400000');
 assert.equal(result.data.feeSummaryScope, 'captured-outer-claim');
 assert.equal(result.data.knownUserNetworkFeesLamports, '0');
 assert.equal(String(Transaction.from(Buffer.from(result.data.transaction,'base64')).feePayer), wallet);
}

async function assertCombinedPayout(f, result) {
 assert.equal(result.status, 202, JSON.stringify(result.data));
 assert.notEqual(result.data.step, 'x-funding');
 assert.equal(result.data.wallet, f.wallet);
 assert.equal(result.data.knownUserNetworkFeesLamports, '10000');
 const state = await f.store.read();
 assert.deepEqual(state.v3CreatorRewardFunding[f.olderSource], f.previousFunding);
 const latest = state.v3CreatorRewardFunding[f.freshSource];
 assert.equal(latest.status, 'finalized');
 assert.equal(latest.feePayer, f.wallet);
 assert(!latest.batch);
 const claims = Object.values(state.v3XClaims);
 assert.equal(claims.length, 2);
 assert(claims.every(claim => claim.wallet === f.wallet && claim.batchId === claims[0].batchId));
 const [schedule, ...others] = Object.values((await f.rewardStore.read()).schedules);
 assert.deepEqual(others, []);
 assert.equal(schedule.manifest.totalAmount, '400000');
 assert.equal(f.current.signs, 1);
 assert.equal(f.current.sends, 1);
 assert.equal(f.payout.signs + f.payout.sends, 0);
 return latest;
}

test('a combined X claim funds its lone fresh source with the receiving wallet before binding both rewards', async t => {
 const f = await mixedFundingFixture(t);
 const approval = await f.post();
 assertCombinedFundingApproval(approval, f.wallet);
 assert.deepEqual((await f.store.read()).v3XClaims || {}, {});
 assert.deepEqual((await f.rewardStore.read()).schedules || {}, {});
 await assertCombinedPayout(f, await f.post(f.current.approve(approval)));
});

test('a combined X retry reconciles the same pending single wire and blocks a different wallet first', async t => {
 const f = await mixedFundingFixture(t);
 const approval = await f.current.run();
 assert.equal(approval.data.phase, 'funding');
 f.current.lost = true;
 assert.equal((await f.current.run(f.current.approve(approval))).data.status, 'verification-pending');
 const before = await f.store.read();
 const pending = before.v3CreatorRewardFunding[f.freshSource];
 assert(pending.signedTransaction);
 f.current.lost = false;
 f.setWallet(f.old.context.wallet);
 assert.equal((await f.post({}, f.old.context.wallet)).status, 409);
 assert.deepEqual(await f.store.read(), before);
 f.setWallet(f.wallet);
 const finalized = await assertCombinedPayout(f, await f.post());
 assert.equal(finalized.signature, pending.signature);
 assert.equal(finalized.signedTransaction, pending.signedTransaction);
});

test('a combined X funding relay stops if the receiving session changes during readiness checks', async t => {
 const f = await mixedFundingFixture(t);
 const approval = await f.post();
 assertCombinedFundingApproval(approval, f.wallet);
 const before = await f.store.read();
 f.onReadiness(async () => f.setWallet(f.old.context.wallet));
 assert.equal((await f.post(f.current.approve(approval))).status, 401);
 assert.deepEqual(await f.store.read(), before);
 assert.equal(f.current.signs + f.current.sends, 0);
});

test('a combined X claim does not fund a new source if a selected claim is already bound to another wallet', async t => {
 const f = await mixedFundingFixture(t);
 await f.store.update(state => {
  state.v3XClaims = {[f.olderSource]:{mint:f.old.context.intent.mint, xUserId:'123',
   wallet:f.old.context.wallet, status:'ready', amountLamports:'200000', fundingSignature:f.previousFunding.signature}};
 });
 const before = await f.store.read();
 assert.equal((await f.post()).status, 403);
 assert.deepEqual(await f.store.read(), before);
 assert.deepEqual((await f.rewardStore.read()).schedules || {}, {});
 assert.equal(f.current.signs + f.current.sends, 0);
});
