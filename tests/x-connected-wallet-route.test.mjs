import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import {createV3XClaimRoutes} from '../server/routes/v3-x-claims.mjs';
import {xWalletRouteFixture} from './helpers/x-wallet-route-fixture.mjs';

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
