// X reward funding (automation, vault, funding) signs app-first like the X payout:
// the approval already carries the app signature, and after the wallet signs the
// server only archives and sends. Runs the real prefunding coordinator offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Message,Transaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {xPrefundingBankFixture} from './helpers/x-wallet-prefund-bank-fixture.mjs';
import {inspectXPrefundingStage} from '../server/x-wallet-prefund-proof.mjs';

const BUCKET='v3CreatorRewardFunding';
function presignFixture(t){
 const f=xPrefundingBankFixture(t),c=f.connection,phaseOf=message=>inspectXPrefundingStage(Transaction.populate(Message.from(Buffer.from(message))),{context:f.context}).phase;
 let height=900,valid=true,hashes=0;
 Object.assign(f,{simulated:[],signed:[],setHeight(h){height=h;},expire(){valid=false;},revive(){valid=true;},
  record:()=>f.state()[BUCKET][f.context.intent.sources[0].source].xWalletPreFunding});
 Object.assign(c,{
  getLatestBlockhash:async()=>{f.latest++;return{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:height+150+(hashes++)};},
  getBlockHeight:async()=>height,isBlockhashValid:async()=>({context:{slot:600},value:valid}),
  simulateTransaction:async tx=>{f.simulated.push(phaseOf(tx.message.serialize()));return{context:{slot:600},value:{err:null}};}});
 const sign=f.signer.remoteSign;f.signer.remoteSign=async message=>{f.signed.push(phaseOf(message));return sign(message);};
 return f;
}
const count=(list,phase)=>list.filter(p=>p===phase).length;

test('prefund approvals are co-signed by the app; after the wallet signs the server only archives and sends',async t=>{
 const f=presignFixture(t);let response=await f.run();
 for(const phase of ['automation','vault','funding']){
  assert.equal(response.status,202);assert.equal(response.data.phase,phase);assert.equal(response.data.authorityPresigned,true);
  const tx=Transaction.from(Buffer.from(response.data.transaction,'base64')),app=tx.signatures[1];
  assert.equal(String(app.publicKey),f.context.authority);assert.equal(tx.signatures[0].signature,null);
  assert.ok(nacl.sign.detached.verify(tx.serializeMessage(),app.signature,f.authority.publicKey.toBytes()),'app signature present at prepare time');
  assert.equal(f.record().attempts[phase].state,'awaiting-wallet');assert.ok(f.record().attempts[phase].presign);
  // Simulated and signed once, before the wallet sees it.
  assert.equal(count(f.signed,phase),1);assert.equal(count(f.simulated,phase),1);
  response=await f.run(f.approve(response));
  // No re-simulation and no second app signature after the approval arrives.
  assert.equal(count(f.signed,phase),1,phase+' signed again after approval');assert.equal(count(f.simulated,phase),1,phase+' simulated again after approval');
  assert.equal(f.record().attempts[phase].state,'verified');assert.equal(f.record().attempts[phase].transportIntent,true);
 }
 assert.equal(response.status,200);assert.equal(response.data.status,'finalized');
 assert.deepEqual(f.seen,['automation','vault','funding']);assert.equal(f.sends,3);assert.equal(f.signs,3);
 assert.equal(response.data.xWalletFeeProofs.length,3);
});

test('a co-signed prefund approval near expiry is renewed before it is shown again',async t=>{
 const f=presignFixture(t),first=await f.run();assert.equal(first.status,202);
 f.setHeight(f.record().attempts.automation.lastValidBlockHeight-10);
 const second=await f.run();
 assert.equal(second.status,202);assert.equal(second.data.phase,'automation');assert.equal(second.data.authorityPresigned,true);
 assert.notEqual(second.data.walletApprovalId,first.data.walletApprovalId);
 assert.equal(f.record().attempts.automation.walletApprovalId,second.data.walletApprovalId);assert.equal(f.sends,0);
});

test('an approval that arrives for a near-expiry but still valid prefund draft is sent, not renewed',async t=>{
 const f=presignFixture(t),first=await f.run();
 f.setHeight(f.record().attempts.automation.lastValidBlockHeight-10);
 const next=await f.run(f.approve(first));
 assert.equal(next.status,202);assert.equal(next.data.phase,'vault');
 assert.deepEqual(f.seen,['automation']);assert.equal(f.record().attempts.automation.walletApprovalId,first.data.walletApprovalId);
});

test('a prefund approval that expired before it was sent is replaced by a new approval request',async t=>{
 const f=presignFixture(t),first=await f.run(),old=f.approve(first);
 f.expire();
 const next=await f.run(old);
 assert.equal(next.status,202);assert.equal(next.data.phase,'automation');
 assert.notEqual(next.data.walletApprovalId,first.data.walletApprovalId);
 assert.equal(f.sends,0,'the expired original was never sent');
 assert.equal(f.record().attempts.automation.walletApprovalId,next.data.walletApprovalId);
 f.revive();
 const stale=await f.run(old);assert.notEqual(stale.status,200);assert.equal(f.sends,0,'the replaced approval cannot be sent');
 const done=await f.run(f.approve(next));assert.equal(done.status,202);assert.equal(done.data.phase,'vault');assert.deepEqual(f.seen,['automation']);
});

test('a co-signed setup original is not archived while another context holds the same setup target',async t=>{
 const f=presignFixture(t),other=xPrefundingBankFixture(t,{sourceStart:15}),first=await f.run();
 assert.equal(other.context.intent.mint,f.context.intent.mint);assert.notEqual(other.context.hash,f.context.hash);
 await f.store.update(state=>{state[BUCKET]['other-context']={xWalletPreFunding:{context:structuredClone(other.context),attempts:{automation:{signingToken:'held'}}}};});
 const blocked=await f.run(f.approve(first));
 assert.equal(blocked.status,503);assert.equal(blocked.data.code,'X_WALLET_ORIGINAL_PENDING');
 assert.equal(f.sends,0);assert.equal(f.record().attempts.automation.state,'awaiting-wallet');assert.ok(!f.record().attempts.automation.transactionBase64);
});
