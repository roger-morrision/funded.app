import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {nativePairedDatabase} from '../helpers/paired-claim-native-postgres.mjs';
import {pairedXFixture} from '../helpers/paired-x-fixture.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';
import {createPairedXClaimService} from '../../server/paired-x-claim-service.mjs';
import {createPairedXPlanStore} from '../../server/paired-x-plan-store.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';
import {verifyPairedClaimPhase} from '../../server/paired-claim-native-proof.mjs';
const {fixture,faults}=nativePairedDatabase(test),deny=()=>assert.fail('Read-only recovery touched signing or raw send.');
async function journey(t){
 const owned=await fixture(t,{kind:'x'}),f=await pairedXFixture();
 f.connection.getBalanceAndContext=async()=>({context:{slot:1000},value:10000000000});f.connection.getBlockHeight=async()=>400;f.connection.sendRawTransaction=deny;
 const pins=phase=>({generationId:f.intent.generationId,intentId:f.context.intentHash,phase});
 let lastStore,lastJournal;const journal=()=>{if(lastStore!==owned.store){lastStore=owned.store;lastJournal=createPairedClaimJournal({store:owned.store,connection:f.connection});}return lastJournal;};
 async function archive(input){
  let row=await journal().readIntent(pins(input.phase));row=await journal().reserveIntent({intent:f.intent,intentHash:f.context.intentHash,expectedRevision:row?.revision,preparation:{phase:input.phase,before:input.before}});
  if(input.phase==='funding'){
   const tx=Transaction.from(Buffer.from(input.original.transactionBase64,'base64'));for(const s of tx.signatures)if(String(s.publicKey)!==f.intent.wallet)s.signature=null;
   row=await journal().retainWalletApproval({...pins('funding'),expectedRevision:row.revision,transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
  }
  const reserved=await journal().reserveSigning({...pins(input.phase),expectedRevision:row.revision,messageHash:row.phases[input.phase].messageHash,costQuote:quotePairedClaimCosts(input)});
  return journal().archiveSigned({...pins(input.phase),ticket:reserved.ticket,original:input.original});
 }
 async function publish(input){const row=await journal().readIntent(pins(input.phase)),proof=await verifyPairedClaimPhase(input);assert(proof);return journal()[input.phase==='funding'?'publishPairedXEntitlement':'publishVerified']({...pins(input.phase),expectedRevision:row.revision,proof});}
 return{f,owned,pins,journal,archive,publish,session:{wallet:f.intent.wallet,xUserId:f.intent.xUserId,expiresAt:Date.now()+60000},authority:new Proxy({},{get:deny})};
}

test('real paired X journal survives reopening through native funded reserve cycle and paid originals',async t=>{
 const j=await journey(t),{f}=j;let row=await j.archive(f.funding);row=await j.publish(f.funding);assert.equal(row.status,'funded');
 const plans=createPairedXPlanStore({store:j.owned.store,connection:f.connection}),plan=await plans.readPlan(j.pins('funding'));assert.equal(plan.kind,'x');assert.equal(plan.context.fundingBlockTime,2);
 for(const phase of ['reserve','cycle','payout']){
  await j.archive(f.states[phase]);await j.owned.reopen();row=await j.publish(f.states[phase]);assert.equal(row.status,phase==='payout'?'paid':'funded');
 }
 const service=createPairedXClaimService({store:j.owned.store,connection:f.connection,authority:j.authority});
 const paid=await service.reconcile({...j.pins('payout'),session:j.session});assert.equal(paid.status,'paid');assert.equal(paid.amountUnits,'100');assert.equal(paid.financialAdmission,false);
 const replay=await service.reconcile({...j.pins('payout'),session:j.session});assert.equal(replay.status,'paid');
 let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r),read=f.connection.getTransaction;
 f.connection.getTransaction=async(s,o)=>{if(s===f.original.signature){entered();await gate;}return read(s,o);};
 const running=service.reconcile({...j.pins('payout'),session:j.session});await started;service.stop();let drained=false;const drain=service.drain().then(()=>drained=true);
 await new Promise(r=>setImmediate(r));assert.equal(drained,false,'Service drain must join the whole native RPC operation.');
 release();assert.equal((await running).status,'paid');await drain;assert.equal(drained,true);
 await assert.rejects(service.reconcile({...j.pins('payout'),session:j.session}),/stop/i);
 row=await j.journal().readIntent(j.pins('payout'));for(const phase of ['funding','reserve','cycle','payout'])assert.equal(row.phases[phase].original.transactionBase64,(phase==='funding'?f.funding:f.states[phase]).original.transactionBase64);
 assert.equal(Object.hasOwn(plans,'transaction'),false);assert.equal(Object.hasOwn(plans,'recordDirectFunded'),false);
});

test('real pending funding cannot publish entitlement or prepare a downstream phase',async t=>{
 const j=await journey(t),{f}=j;await j.archive(f.funding);f.funding.native.meta.err={InstructionError:[0,'failed']};assert.equal(await verifyPairedClaimPhase(f.funding),null);
 const row=await j.journal().readIntent(j.pins('funding'));assert.equal(row.plan,undefined);
 await assert.rejects(j.journal().reserveIntent({intent:f.intent,intentHash:f.context.intentHash,expectedRevision:row.revision,preparation:{phase:'reserve',before:f.states.reserve.before}}),/fund|entitle|plan|native/i);
 await assert.rejects(createPairedXPlanStore({store:j.owned.store,connection:f.connection}).readPlan(j.pins('funding')),/fund|native/i);
 const service=createPairedXClaimService({store:j.owned.store,connection:f.connection,authority:j.authority});
 const result=await service.reconcile({...j.pins('funding'),session:j.session});assert.equal(result.status,'verification-pending');assert.equal(result.amountUnits,undefined);
});

test('downstream lost archive acknowledgement preserves its original and recovery invokes no custody',async t=>{
 const j=await journey(t),{f}=j;await j.archive(f.funding);await j.publish(f.funding);await j.archive(f.states.reserve);await j.publish(f.states.reserve);await j.archive(f.states.cycle);await j.publish(f.states.cycle);
 // Fail only after the actual native COMMIT containing the payout wire.
 let row=await j.journal().readIntent(j.pins('payout'));row=await j.journal().reserveIntent({intent:f.intent,intentHash:f.context.intentHash,expectedRevision:row.revision,preparation:{phase:'payout',before:f.before}});
 const reserved=await j.journal().reserveSigning({...j.pins('payout'),expectedRevision:row.revision,messageHash:row.phases.payout.messageHash,costQuote:quotePairedClaimCosts(f)});
 faults.afterCommit=()=>{throw Error('LOST PAIRED X ARCHIVE ACK');};await assert.rejects(j.journal().archiveSigned({...j.pins('payout'),ticket:reserved.ticket,original:f.original}),/LOST/);
 await j.owned.reopen();const service=createPairedXClaimService({store:j.owned.store,connection:f.connection,authority:j.authority});
 assert.equal((await service.reconcile({...j.pins('payout'),session:j.session})).status,'paid');
 row=await j.journal().readIntent(j.pins('payout'));assert.equal(row.phases.payout.original.transactionBase64,f.original.transactionBase64);
 await assert.rejects(service.executePhase({...j.pins('payout'),session:{...j.session,xUserId:'wrong'}}),/identity|beneficiary/i);
});
