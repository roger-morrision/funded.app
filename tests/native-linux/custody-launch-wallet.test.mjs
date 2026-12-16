import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyLaunchBootstrapFixture} from '../helpers/custody-launch-bootstrap-fixture.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {createCustodyLaunchWallet} from '../../server/custody-launch-wallet.mjs';
import {requireOwnedCustodyPreparationRepository} from '../../server/postgres-store.mjs';

async function fixture(t){
 const f=await custodyLaunchBootstrapFixture(t);
 const open=()=>{
  const producer=createCustodyLaunchWallet({custodyResident:f.custodyOwner});
  t.after(async()=>{producer.stop();await producer.drain();});
  return producer;
 };
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction;
 tx.signatures.forEach(sig=>sig.fill(0));
 const input={...f.request,registration:structuredClone(f.registration),transactionBase64:Buffer.from(tx.serialize()).toString('base64')};
 return {...f,open,producer:open(),unsigned:input};
}
test('launch wallet captures both contributions before eligibility and proves only creator consent after restart',async t=>{
 const f=await fixture(t),{producer,unsigned}=f;
 await assert.rejects(producer.prepare(f.request));
 await assert.rejects(producer.prepare({...unsigned,registration:{...unsigned.registration,communityAllocation:4}}));
 const {capture,preparation}=await producer.prepare(unsigned),{preparationId}=preparation;
 assert.equal(preparation.financialAdmission,false);assert.equal(preparation.platformEconomicsApproved,false);
 assert.deepEqual(preparation.walletSigners,[unsigned.registration.creatorWallet,unsigned.mint]);
 const submission={capture,walletTransactionBase64:f.request.transactionBase64};
 await assert.rejects(producer.submitWallet({...submission,capture:{}}));
 await assert.rejects(producer.submitWallet({...submission,walletTransactionBase64:unsigned.transactionBase64}));
 await assert.rejects(producer.prepare({...unsigned,lastValidBlockHeight:unsigned.lastValidBlockHeight+1}),/original|differs/i);
 producer.stop();
 for(let i=0;i<2;i++)assert.equal((await producer.submitWallet(submission)).status,'recovery-only');
 const archived=await requireOwnedCustodyPreparationRepository(f.store).read({preparationId});
 assert.equal(archived.partials.length,1);
 assert.equal(archived.partials[0].walletTransactionBase64,f.request.transactionBase64);
 const reopened=f.open(),recovered=await reopened.recover({preparationId});
 assert.equal(recovered.status,'wallet-archived');assert.equal(recovered.unsignedTransactionBase64,undefined);
 assert.equal(recovered.walletTransactionBase64,undefined);
 assert.equal((await reopened.prepare(unsigned)).preparation.status,'wallet-archived');
 const proof=await reopened.verifyConsent({preparationId,policySignature:f.request.registration.policySignature});
 assert.equal(proof.platformEconomicsApproved,false);assert.equal(proof.financialAdmission,false);
 assert.equal(proof.signature,f.request.registration.signature);
 await assert.rejects(reopened.verifyConsent({preparationId,policySignature:'wrong'}));
 await assert.rejects(reopened.recover({preparationId:'0'.repeat(64)}));
});
test('changed eligibility never discards the late original or allows a replacement message',async t=>{
 const f=await fixture(t),{producer,unsigned}=f;
 const {preparation}=await producer.prepare(unsigned);
 producer.stop();
 const reopened=f.open();
 const repository=requireOwnedCustodyPreparationRepository(f.store);
 let seen=false;
 f.connection.isBlockhashValid=async()=>{
  seen=true;
  const stored=await repository.read({preparationId:preparation.preparationId});
  assert.equal(stored.partials[0].walletTransactionBase64,f.request.transactionBase64);
  return {context:{slot:f.clock.slot+1},value:false};
 };
 await assert.rejects(reopened.submitWallet({preparationId:'0'.repeat(64),walletTransactionBase64:f.request.transactionBase64}));
 await assert.rejects(reopened.submitWallet({preparationId:preparation.preparationId,walletTransactionBase64:unsigned.transactionBase64}));
 const archived=await reopened.submitWallet({preparationId:preparation.preparationId,walletTransactionBase64:f.request.transactionBase64});
 assert.equal(seen,true);assert.equal(archived.status,'recovery-only');assert.equal(archived.originalOnly,true);
 await assert.rejects(reopened.verifyConsent({preparationId:preparation.preparationId,policySignature:f.request.registration.policySignature}),/lifetime|blockhash/i);
});
