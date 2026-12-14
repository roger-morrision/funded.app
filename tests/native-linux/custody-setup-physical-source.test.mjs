import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyResidentExecution} from '../../server/custody-resident-execution.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import nacl from 'tweetnacl';
import {assertDevnetGenerationSourcePermit} from '../../server/devnet-generation-admission.mjs';
import {bindCustodyResidentRole} from '../../server/custody-resident-role.mjs';
import {verifyCustodyResidentPolicy} from '../../server/custody-resident-policy.mjs';
import {consumeCustodySignerInvocation} from '../../server/custody-reservation-journal.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createCustodyResidentSigner} from '../../server/custody-resident-signer.mjs';

test('actual paid setup performs one authority key use, immediate archive and one transport of the retained original',async t=>{
 const f=await custodySourcePhysicalFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});t.after(async()=>{execution.stop();await execution.drain();});let sends=0,wire;
 f.connection.sendRawTransaction=async bytes=>{sends++;wire=decodeCustodyWire(Buffer.from(bytes).toString('base64'));assert.equal(wire.signatures.length,1);const row=await f.journal.readOriginal(f.scope);assert.equal(row.original.transactionBase64,wire.raw.toString('base64'),'Exact signature bytes must already be durable before transport.');assert.equal(row.transport.status,'reserved');return f.landVault(wire.raw.toString('base64')).signature;};
 const result=await execution.execute({schemaVersion:1,reservationId:f.scope.reservationId});assert.equal(sends,1);assert.equal(f.keyOpens,1);assert.equal(result.originalArchived,true);assert.equal(result.financialAdmission,false);assert(!/transactionBase64|messageBase64|signerInvocations/.test(JSON.stringify(result)));
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.signerInvocations.length,1);assert.equal(row.contributions.length,1);assert.equal(row.transport.status,'submitted');assert.equal(row.original.signature,bs58.encode(wire.transaction.signatures[0]));
 const terminal=await execution.execute({schemaVersion:1,reservationId:f.scope.reservationId});assert.equal(terminal.terminalOutcome,'succeeded');assert.equal(terminal.signature,row.original.signature);assert.equal(sends,1);assert.equal(f.keyOpens,1);
});

test('post-invocation budget revocation prevents key opening and retains the consumed original opportunity for recovery',async t=>{
 const f=await custodySourcePhysicalFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});t.after(async()=>{execution.stop();await execution.drain();});let sends=0;const balance=f.connection.getBalanceAndContext;
 f.connection.getBalanceAndContext=async(...args)=>{const value=await balance(...args),row=(await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[f.scope.reservationId])).rows[0].payload;return row.signerInvocations?.length?{...value,value:3000005999}:value;};f.connection.sendRawTransaction=async()=>{sends++;assert.fail('Revoked budget cannot send.');};
 await assert.rejects(execution.execute({schemaVersion:1,reservationId:f.scope.reservationId}),/floor|budget/i);assert.equal(f.keyOpens,0);assert.equal(sends,0);
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.signerInvocations.length,1);assert.equal(row.original,undefined);
 const recovered=await execution.execute({schemaVersion:1,reservationId:f.scope.reservationId});assert.equal(recovered.originalArchived,false);assert.equal(f.keyOpens,0);
});

test('concurrent source permits require the actual single invocation ticket and never make its consumption reusable',async t=>{
 const f=await custodySourcePhysicalFixture(t),permits=await Promise.all([f.generation.requireSource(f.sourceRequest),f.generation.requireSource(f.sourceRequest)]),binding=await bindCustodyResidentRole({resident:f.custodyOwner,signerPublicKey:f.request.authority}),policy=await verifyCustodyResidentPolicy({binding,...f.scope});assert(policy);
 const begun=await Promise.all([f.journal.beginSignerInvocation({...f.scope,publicKey:f.request.authority,policy}),f.journal.beginSignerInvocation({...f.scope,publicKey:f.request.authority,policy})]),tickets=begun.filter(value=>value.invocation);assert.equal(tickets.length,1);const invocation=tickets[0].invocation,pins={generation:f.generation,permit:permits[0],...f.sourceRequest,store:f.store,rewardStore:f.rewardStore};
 await assertDevnetGenerationSourcePermit({...pins,invocation});await assert.rejects(assertDevnetGenerationSourcePermit({...pins,permit:permits[1]}),/prior.*invocation|stage/i);
 await assert.rejects(assertDevnetGenerationSourcePermit({...pins,invocation:{...invocation}}),/actual owned.*invocation/i);
 await assert.rejects(assertDevnetGenerationSourcePermit({...pins,transport:{}}),/operation ticket/i);
 await assert.rejects(assertDevnetGenerationSourcePermit({...pins,stage:'after-cas'}),/exact.*field/i);
 const ticketPins={store:f.store,publicKey:f.request.authority,reservationId:f.scope.reservationId,messageHash:f.saved.row.messageHash};consumeCustodySignerInvocation(invocation,ticketPins);await assertDevnetGenerationSourcePermit({...pins,invocation});assert.throws(()=>consumeCustodySignerInvocation(invocation,ticketPins),/already consumed/i);assert.equal(f.keyOpens,0);
});

test('signature bytes enter the captured archive before later source revocation can refuse transport',async t=>{
 const f=await custodySourcePhysicalFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});t.after(async()=>{execution.stop();await execution.drain();});let signed=0,sends=0;const sign=nacl.sign.detached,wrapped=(message,secret)=>{const signature=sign(message,secret);if(Buffer.from(message).equals(f.wire.message)){signed++;f.event.transaction.meta.err={InstructionError:[0,'SyntheticEligibilityRevoked']};}return signature;};wrapped.verify=sign.verify;t.mock.method(nacl.sign,'detached',wrapped);
 f.connection.sendRawTransaction=async()=>{sends++;assert.fail('Closed source cannot start transport.');};
 await assert.rejects(execution.execute({schemaVersion:1,reservationId:f.scope.reservationId}),/creation|finalized|native|eligible/i);assert.equal(signed,1);assert.equal(f.keyOpens,1);assert.equal(sends,0);
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.contributions.length,1);assert(row.original);assert.equal(decodeCustodyWire(row.original.transactionBase64).signatures.length,1);assert.equal(row.transport,undefined);
 const recovered=await execution.recover({schemaVersion:1,reservationId:f.scope.reservationId});assert.equal(recovered.originalArchived,true);assert.equal(sends,0);assert.equal(f.keyOpens,1);
});

test('lost transport acknowledgement retains the same archived original and fresh actual owner recovers without another send',async t=>{
 const f=await custodySourcePhysicalFixture(t),execution=await createCustodyResidentExecution({resident:f.custodyOwner});t.after(async()=>{execution.stop();await execution.drain();});let sends=0,original;
 f.connection.sendRawTransaction=async bytes=>{sends++;original=Buffer.from(bytes).toString('base64');throw Error('Synthetic bank accepted but ACK was lost.');};
 const input={schemaVersion:1,reservationId:f.scope.reservationId},result=await execution.execute(input);assert.equal(result.originalArchived,true);assert.equal((await f.journal.readOriginal(f.scope)).transport.status,'uncertain');assert.equal(sends,1);assert.equal(f.keyOpens,1);
 f.event.transaction.meta.err={InstructionError:[0,'SyntheticSourceClosed']};await execution.execute(input);
 const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident}),actual=requireDevnetGenerationCustodyResident(owner);f.trackStore(actual.store);const fresh=await createCustodyResidentExecution({resident:owner});t.after(async()=>{fresh.stop();await fresh.drain();});const recovered=await fresh.execute(input);assert.equal(recovered.originalArchived,true);
 assert.equal((await f.journal.readOriginal(f.scope)).original.transactionBase64,original);assert.equal(sends,1);assert.equal(f.keyOpens,1);
});

test('known native original is reconciliation only even while its setup target is absent',async t=>{
 const f=await custodySourcePhysicalFixture(t),signer=await createCustodyResidentSigner({resident:f.custodyOwner});t.after(async()=>{signer.stop();await signer.drain();});
 await signer.signContribution({schemaVersion:1,reservationId:f.scope.reservationId,signerPublicKey:f.request.authority});const row=await f.journal.readOriginal(f.scope),{signerPublicKey,...common}=f.sourceRequest,request={...common,operation:'custody-send',wireHash:row.original.wireHash};
 f.transactions.set(row.original.signature,{slot:f.clock.slot+1,meta:{err:{InstructionError:[0,'SyntheticFailedOriginal']}}});
 await assert.rejects(f.generation.requireSource(request),/preflight|known|reconcil|transport/i);assert.equal((await f.journal.readOriginal(f.scope)).transport,undefined);assert.equal(f.keyOpens,1);
});

test('new setup transport permission cannot replace the independently required durable authority policy invocation',async t=>{
 const f=await custodySourcePhysicalFixture(t),wire=decodeCustodyWire(f.request.transactionBase64);wire.transaction.signatures[0]=nacl.sign.detached(wire.message,f.key.secretKey);const archived=await f.saved.archiveWriter.archive({transactionBase64:Buffer.from(wire.transaction.serialize()).toString('base64')}),{signerPublicKey,...common}=f.sourceRequest;
 await assert.rejects(f.generation.requireSource({...common,operation:'custody-send',wireHash:archived.row.original.wireHash}),/authority.*policy|invocation/i);assert.equal(f.keyOpens,0);
});
