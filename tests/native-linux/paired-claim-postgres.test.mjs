import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {nativePairedDatabase} from '../helpers/paired-claim-native-postgres.mjs';
import {consumePairedSigningTicket,consumePairedTransportPermit} from '../../server/paired-claim-journal.mjs';
import {requirePairedClaimIntent,pairedClaimDigest} from '../../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';
import {verifyPairedClaimPhase} from '../../server/paired-claim-native-proof.mjs';
import {inspectPostgresStoreIdentity} from '../../server/postgres-store.mjs';

const {fixture,control,faults}=nativePairedDatabase(test);
const saved=f=>f.journal.readIntent({generationId:f.intent.generationId,intentId:f.id});
async function reserve(f){
 f.id=requirePairedClaimIntent(f.intent).intentHash;
 return f.journal.reserveIntent({intent:f.intent,intentHash:f.id,preparation:{phase:'funding',before:f.before}});
}
async function approval(f){
 const row=await reserve(f),tx=Transaction.from(Buffer.from(f.original.transactionBase64,'base64'));
 for(const s of tx.signatures)if(String(s.publicKey)!==f.intent.wallet)s.signature=null;
 return f.journal.retainWalletApproval({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
}
async function signing(f){
 const row=await approval(f),costQuote=quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before});
 return f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',messageHash:row.phases.funding.messageHash,costQuote});
}
async function archived(f){
 const signed=await signing(f);consumePairedSigningTicket(signed.ticket,{intentId:f.id,phase:'funding',messageHash:signed.row.phases.funding.messageHash});
 return f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase:'funding',ticket:signed.ticket,original:f.original});
}

test('actual factory alias retains private paired originals across restart without public ledger projection',async t=>{
 const f=await fixture(t),row=await archived(f);assert.equal(row.phases.funding.original.transactionBase64,f.original.transactionBase64);
 assert.equal(row.financialAdmission,false);await f.reopen();assert.deepEqual(await saved(f),row);
 assert(!JSON.stringify(await f.store.read()).includes(f.original.transactionBase64));assert(!JSON.stringify(await f.store.readPublicBuckets()).includes(f.original.transactionBase64));
 const summary=await f.journal.readWalletSummary({generationId:f.intent.generationId,wallet:f.intent.wallet,xUserId:null});
 assert.equal(summary.length,1);assert(!JSON.stringify(summary).includes(f.original.transactionBase64));
 assert.deepEqual(await f.journal.readWalletSummary({generationId:f.intent.generationId,wallet:f.intent.authority,xUserId:null}),[]);
});

test('concurrent signing CAS permits one reservation and one local signing consumption',async t=>{
 const f=await fixture(t),row=await approval(f),options={generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',messageHash:row.phases.funding.messageHash,costQuote:quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before})};
 const outcomes=await Promise.allSettled([f.journal.reserveSigning(options),f.journal.reserveSigning(options)]);
 assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1);const accepted=outcomes.find(v=>v.status==='fulfilled').value;
 const pins={intentId:f.id,phase:'funding',messageHash:options.messageHash};assert.equal(consumePairedSigningTicket(accepted.ticket,pins).financialAdmission,false);
 assert.throws(()=>consumePairedSigningTicket(accepted.ticket,pins),/used|consumed/i);
 assert.throws(()=>consumePairedSigningTicket({...accepted.ticket},pins),/owned|ticket/i);
});

test('late full bytes are retained after budget refusal and prior wallet signatures cannot be removed',async t=>{
 const f=await fixture(t),sign=await signing(f);f.connection.getBalanceAndContext=async()=>({context:{slot:1000},value:3000000000});
 const row=await f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase:'funding',ticket:sign.ticket,original:f.original});
 await assert.rejects(f.journal.reserveTransport({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash}),/reserve|floor|balance/i);
 assert.equal((await saved(f)).phases.funding.original.transactionBase64,f.original.transactionBase64);
 const tx=Transaction.from(Buffer.from(f.original.transactionBase64,'base64'));tx.signatures.find(s=>String(s.publicKey)===f.intent.wallet).signature=null;
 await assert.rejects(f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase:'funding',ticket:sign.ticket,original:{transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')}}));
 assert.equal((await saved(f)).phases.funding.original.transactionBase64,f.original.transactionBase64);
});

test('lost actual signing COMMIT acknowledgement poisons ownership and never permits a second signer after reopen',async t=>{
 const f=await fixture(t),row=await approval(f),costQuote=quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before});
 faults.afterCommit=()=>{throw Error('LOST PAIRED COMMIT ACK');};
 await assert.rejects(f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',messageHash:row.phases.funding.messageHash,costQuote}),/LOST/);
 await assert.rejects(saved(f),/uncertain|owned/i);await f.reopen();const committed=await saved(f);assert(committed.phases.funding.signing);
 await assert.rejects(f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:committed.revision,phase:'funding',messageHash:committed.phases.funding.messageHash,costQuote}),/sign|reservation/i);
});

test('lost actual transport COMMIT acknowledgement retains one reserved send through restart',async t=>{
 const f=await fixture(t),row=await archived(f);faults.afterCommit=()=>{throw Error('LOST TRANSPORT ACK');};
 await assert.rejects(f.journal.reserveTransport({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash}),/LOST/);
 await f.reopen();const committed=await saved(f);assert.equal(committed.phases.funding.transport.status,'reserved');
 await assert.rejects(f.journal.reserveTransport({generationId:f.intent.generationId,intentId:f.id,expectedRevision:committed.revision,phase:'funding',wireHash:committed.phases.funding.original.wireHash}),/transport|send|reservation/i);
});

test('one transport permit may be consumed once and cannot reopen after uncertain outcome',async t=>{
 const f=await fixture(t),row=await archived(f),options={generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash};
 const result=await f.journal.reserveTransport(options),pins={intentId:f.id,phase:'funding',wireHash:options.wireHash};
 assert.equal(consumePairedTransportPermit(result.permit,pins).maxRetries,0);assert.throws(()=>consumePairedTransportPermit(result.permit,pins),/used|consumed/i);
 await f.journal.markTransportOutcome({permit:result.permit,status:'uncertain'});await f.reopen();const current=await saved(f);assert.equal(current.phases.funding.transport.status,'uncertain');
 await assert.rejects(f.journal.reserveTransport({...options,expectedRevision:current.revision}),/transport|send|reservation/i);
});

test('unsafe actual transaction durability refuses before paired mutation and remains poisoned',async t=>{
 const f=await fixture(t,{options:'&options=-c%20synchronous_commit%3Doff'});
 await assert.rejects(reserve(f),/synchronous_commit|uncertain/i);assert.equal((await control.query('SELECT count(*) AS n FROM paired_claim_journal')).rows[0].n,'0');
 await assert.rejects(reserve(f),/uncertain|owned/i);
});

test('owned journal drain joins actual COMMIT acknowledgement before completion',async t=>{
 const f=await fixture(t),hold={entered:Promise.withResolvers(),release:Promise.withResolvers()};faults.holdCommit=hold;
 const pending=reserve(f);await hold.entered.promise;let drained=false;const drain=f.journal.drain().then(()=>drained=true);
 try{await new Promise(setImmediate);assert.equal(drained,false);}finally{hold.release.resolve();}
 await pending;await drain;assert.equal(drained,true);assert(await saved(f));
});

test('only a real native proof can publish funding and paid status; copied JSON is refused',async t=>{
 const f=await fixture(t),row=await archived(f),proof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before:f.before,original:f.original,expectedContext:f.expectedContext});assert(proof);
 const opts={generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:row.revision};
 await assert.rejects(f.journal.publishVerified({...opts,proof:structuredClone(proof)}),/proof|branded|native/i);
 const verified=await f.journal.publishVerified({...opts,proof});assert.equal(verified.status,'paid');assert.equal(verified.phases.funding.proof.amountUnits,f.intent.amountUnits);
});

test('paired X native funding and deterministic single-leaf entitlement publish in one owned transaction',async t=>{
 const f=await fixture(t,{kind:'x'}),row=await archived(f),proof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before:f.before,original:f.original,expectedContext:f.expectedContext});assert(proof);
 const opts={generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:row.revision,proof};
 await assert.rejects(f.journal.publishVerified(opts),/entitlement|paired.X/i);
 const funded=await f.journal.publishPairedXEntitlement(opts);assert.equal(funded.status,'funded');assert.equal(funded.plan.kind,'x');assert.equal(funded.plan.manifest.asset,f.intent.quoteMint);
 assert.equal(funded.plan.manifest.leaves.length,1);assert.equal(funded.plan.manifest.leaves[0].recipient,f.intent.wallet);assert.equal(funded.plan.manifest.leaves[0].amount,f.intent.amountUnits);
 assert.equal(funded.plan.fundingProofHash,funded.phases.funding.proof.proofHash);await f.reopen();assert.deepEqual((await saved(f)).plan,funded.plan);
});

test('signing consumption rechecks actual owner and stopped admission while late bytes remain retainable',async t=>{
 const f=await fixture(t),sign=await signing(f);f.journal.stop();
 assert.throws(()=>consumePairedSigningTicket(sign.ticket,{intentId:f.id,phase:'funding',messageHash:sign.row.phases.funding.messageHash}),/stop|admission/i);
 const row=await f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase:'funding',ticket:sign.ticket,original:f.original});
 assert.equal(row.phases.funding.original.transactionBase64,f.original.transactionBase64);
 await assert.rejects(f.journal.reserveTransport({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash}),/stop|admission/i);
});

test('signing and transport capabilities cannot be consumed after actual owner closes',async t=>{
 const f=await fixture(t),sign=await signing(f);await f.store.close();
 assert.throws(()=>consumePairedSigningTicket(sign.ticket,{intentId:f.id,phase:'funding',messageHash:sign.row.phases.funding.messageHash}),/owned|closed|stopped/i);
 const g=await fixture(t),row=await archived(g),sent=await g.journal.reserveTransport({generationId:g.intent.generationId,intentId:g.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash});
 await g.store.close();assert.throws(()=>consumePairedTransportPermit(sent.permit,{intentId:g.id,phase:'funding',wireHash:row.phases.funding.original.wireHash}),/owned|closed|stopped/i);
});

test('post-COMMIT expiry retains authority reservation and full original but returns no fresh ticket or send',async t=>{
 const f=await fixture(t),approved=await approval(f),costQuote=quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before});
 faults.afterCommit=()=>{f.connection.getBlockHeight=async()=>501;};
 await assert.rejects(f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:approved.revision,phase:'funding',messageHash:approved.phases.funding.messageHash,costQuote}),/expired/i);
 assert((await saved(f)).phases.funding.signing);
 const g=await fixture(t),row=await archived(g);faults.afterCommit=()=>{g.connection.getBlockHeight=async()=>501;};
 await assert.rejects(g.journal.reserveTransport({generationId:g.intent.generationId,intentId:g.id,expectedRevision:row.revision,phase:'funding',wireHash:row.phases.funding.original.wireHash}),/expired/i);
 const retained=await saved(g);assert.equal(retained.phases.funding.transport.status,'reserved');assert.equal(retained.phases.funding.original.transactionBase64,g.original.transactionBase64);
});

test('all unresolved paired authority holds constrain signing across generations and categories',async t=>{
 const f=await fixture(t),a=await approval(f),g=await fixture(t,{kind:'referral',reset:false});g.intent.generationId='synthetic-generation-v2';const b=await approval(g);
 const one=quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before}),two=quotePairedClaimCosts({intent:g.intent,phase:'funding',before:g.before});
 const balance=3000000000+Math.max(Number(one.maximumAuthorityDebitLamports),Number(two.maximumAuthorityDebitLamports));
 f.connection.getBalanceAndContext=g.connection.getBalanceAndContext=async()=>({context:{slot:1000},value:balance});
 const args=(h,r,q)=>({generationId:h.intent.generationId,intentId:h.id,expectedRevision:r.revision,phase:'funding',messageHash:r.phases.funding.messageHash,costQuote:q});
 const outcomes=await Promise.allSettled([f.journal.reserveSigning(args(f,a,one)),g.journal.reserveSigning(args(g,b,two))]);
 assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);assert.match(outcomes.find(o=>o.status==='rejected').reason.message,/floor|balance|reserve/i);
 assert.equal((await control.query("SELECT count(*) AS n FROM paired_claim_journal WHERE payload#>'{phases,funding,signing}' IS NOT NULL")).rows[0].n,'1');
});

test('late archive after restart matches a saved signing reservation without granting another signer',async t=>{
 const f=await fixture(t),sign=await signing(f),reservationId=sign.row.phases.funding.signing.reservationId;await f.reopen();
 const row=await f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase:'funding',reservationId,original:f.original});
 assert.equal(row.phases.funding.original.transactionBase64,f.original.transactionBase64);
 await assert.rejects(f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase:'funding',messageHash:row.phases.funding.messageHash,costQuote:row.phases.funding.costQuote}),/sign|reservation/i);
});

test('durability changed by the actual write transaction refuses COMMIT and seals its factory owner',async t=>{
 const f=await fixture(t);
 await control.query("CREATE FUNCTION paired_test_unsafe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM set_config('synchronous_commit','off',true); RETURN NEW; END $$");
 await control.query('CREATE TRIGGER paired_test_unsafe AFTER INSERT ON paired_claim_journal FOR EACH ROW EXECUTE FUNCTION paired_test_unsafe()');
 t.after(async()=>{await control.query('DROP TRIGGER IF EXISTS paired_test_unsafe ON paired_claim_journal');await control.query('DROP FUNCTION IF EXISTS paired_test_unsafe()');});
 await assert.rejects(reserve(f),/synchronous_commit|uncertain/i);
 assert.equal((await control.query('SELECT count(*) AS n FROM paired_claim_journal')).rows[0].n,'0');
 await assert.rejects(reserve(f),/uncertain|owned/i);
});

test('a mismatched uncached archive readback seals ownership while retaining the committed row',async t=>{
 const f=await fixture(t);faults.afterCommit=async()=>{await control.query("UPDATE paired_claim_journal SET payload=jsonb_set(payload,'{pendingReason}','\"unexpected readback\"')");};
 await assert.rejects(reserve(f),/readback|uncertain/i);await assert.rejects(saved(f),/uncertain|owned/i);
 await f.reopen();assert.equal((await saved(f)).pendingReason,'unexpected readback');
});

test('journal ownership follows actual server fingerprint and exact alias methods at each operation',async t=>{
 const f=await fixture(t),identity=await inspectPostgresStoreIdentity(f.store);assert.equal(identity.databaseName,'funded_launch_test');assert.match(identity.databaseServerIdentitySha256,/^[a-f0-9]{64}$/);
 await f.reopen();assert.equal((await inspectPostgresStoreIdentity(f.store)).databaseServerIdentitySha256,identity.databaseServerIdentitySha256);
 const original=f.store.read;f.store.read=()=>assert.fail('Changed method must never execute.');
 await assert.rejects(reserve(f),/owned|method|alias/i);f.store.read=original;
 assert.equal((await control.query('SELECT count(*) AS n FROM paired_claim_journal')).rows[0].n,'0');
});

test('creator and referral setup share one authority original across quote/category intent resources',async t=>{
 const f=await fixture(t,{phase:'automation'}),g=await fixture(t,{kind:'referral',phase:'automation',reset:false});
 async function prepare(h){h.id=requirePairedClaimIntent(h.intent).intentHash;return h.journal.reserveIntent({intent:h.intent,intentHash:h.id,preparation:{phase:'automation',before:h.before}});}
 const a=await prepare(f),b=await prepare(g),args=(h,r)=>({generationId:h.intent.generationId,intentId:h.id,expectedRevision:r.revision,phase:'automation',messageHash:r.phases.automation.messageHash,costQuote:quotePairedClaimCosts({intent:h.intent,phase:'automation',before:h.before})});
 const results=await Promise.allSettled([f.journal.reserveSigning(args(f,a)),g.journal.reserveSigning(args(g,b))]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.match(results.find(r=>r.status==='rejected').reason.message,/setup|original/i);
 assert.equal((await control.query("SELECT count(*) AS n FROM paired_claim_journal WHERE payload#>'{phases,automation,signing}' IS NOT NULL")).rows[0].n,'1');
});

test('a native proof for the same signed message cannot substitute another saved preparation or cost quote',async t=>{
 const f=await fixture(t),row=await archived(f),before=structuredClone(f.before);before.slot++;
 const proof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before,original:f.original,expectedContext:f.expectedContext});assert(proof);
 await assert.rejects(f.journal.publishVerified({generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:row.revision,proof}),/before|cost|preparation/i);
 assert.equal((await saved(f)).phases.funding.proof,undefined);
});

test('native reproof at a later finalized tip retains the first immutable paired proof and X plan',async t=>{
 const f=await fixture(t,{kind:'x'}),row=await archived(f),proof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before:f.before,original:f.original,expectedContext:f.expectedContext});assert(proof);
 const paid=await f.journal.publishPairedXEntitlement({generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:row.revision,proof});
 f.mutate('later-context');const nextProof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before:f.before,original:f.original,expectedContext:f.expectedContext});assert(nextProof);
 const replay=await f.journal.publishPairedXEntitlement({generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:paid.revision,proof:nextProof});assert.deepEqual(replay,paid);
});

test('paired X native funding context gates durable reserve cycle and payout originals in exact order',async t=>{
 const f=await fixture(t,{kind:'x'}),funding=await archived(f),proof=await verifyPairedClaimPhase({connection:f.connection,intent:f.intent,phase:'funding',before:f.before,original:f.original,expectedContext:f.expectedContext});assert(proof);
 let row=await f.journal.publishPairedXEntitlement({generationId:f.intent.generationId,intentId:f.id,phase:'funding',expectedRevision:funding.revision,proof});assert(row.plan.contextHash);
 const {pairedXFixture}=await import('../helpers/paired-x-fixture.mjs'),x=await pairedXFixture();assert.deepEqual(x.intent,f.intent);
 await assert.rejects(f.journal.reserveIntent({intent:f.intent,intentHash:f.id,expectedRevision:row.revision,preparation:{phase:'payout',before:x.states.payout.before}}),/cycle|order|phase/i);
 for(const phase of ['reserve','cycle','payout']){
  const state=x.states[phase];row=await f.journal.reserveIntent({intent:f.intent,intentHash:f.id,expectedRevision:row.revision,preparation:{phase,before:state.before}});
  const reservation=await f.journal.reserveSigning({generationId:f.intent.generationId,intentId:f.id,expectedRevision:row.revision,phase,messageHash:row.phases[phase].messageHash,costQuote:quotePairedClaimCosts({intent:f.intent,phase,before:state.before})});
  row=await f.journal.archiveSigned({generationId:f.intent.generationId,intentId:f.id,phase,ticket:reservation.ticket,original:state.original});
  const nativeProof=await verifyPairedClaimPhase(state);assert(nativeProof,phase);
  row=await f.journal.publishVerified({generationId:f.intent.generationId,intentId:f.id,phase,expectedRevision:row.revision,proof:nativeProof});assert.equal(row.status,phase==='payout'?'paid':'funded');
 }
 assert.equal(row.phases.payout.proof.amountUnits,f.intent.amountUnits);assert.equal(row.phases.payout.proof.pairedXContextHash,row.plan.contextHash);
});
