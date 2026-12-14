import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {nativePairedDatabase} from '../helpers/paired-claim-native-postgres.mjs';
import {createPairedClaimTransport} from '../../server/paired-claim-transport.mjs';
import {createPairedClaimService} from '../../server/paired-claim-service.mjs';
import {requirePairedClaimIntent} from '../../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';
import {createPairedTokenClaimRoutes} from '../../server/routes/paired-token-claims.mjs';
import {createPairedXClaimService} from '../../server/paired-x-claim-service.mjs';
const {fixture,faults}=nativePairedDatabase(test);
const pins=f=>({generationId:f.intent.generationId,intentId:f.id,phase:'funding'});
async function prepared(f){f.id=requirePairedClaimIntent(f.intent).intentHash;return f.journal.reserveIntent({intent:f.intent,intentHash:f.id,preparation:{phase:'funding',before:f.before}});}
function approval(f){const tx=Transaction.from(Buffer.from(f.original.transactionBase64,'base64'));for(const s of tx.signatures)if(String(s.publicKey)!==f.intent.wallet)s.signature=null;return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');}
async function reserved(f){let row=await prepared(f);row=await f.journal.retainWalletApproval({...pins(f),expectedRevision:row.revision,transactionBase64:approval(f)});return f.journal.reserveSigning({...pins(f),expectedRevision:row.revision,messageHash:row.phases.funding.messageHash,costQuote:quotePairedClaimCosts({intent:f.intent,phase:'funding',before:f.before})});}
const deny=()=>assert.fail('Recovery must never invoke signer or raw send.');
const transport=f=>createPairedClaimTransport({store:f.store,connection:f.connection,authority:new Proxy({},{get:deny})});

test('real private journal cannot turn a copied generation or boolean into authority signing or raw transport',async t=>{
 const f=await fixture(t);await prepared(f);f.connection.sendRawTransaction=deny;
 const tx=createPairedClaimTransport({store:f.store,generation:{financialAdmission:true,transportAllowed:true,requireSource:deny},connection:f.connection,authority:new Proxy({},{get:deny})});
 await assert.rejects(tx.execute({...pins(f),walletApproval:approval(f)}),/generation|admission|private/i);
 assert.equal((await f.journal.readIntent(pins(f))).phases.funding.signing,undefined);
});

test('actual paired route composes only an owned service and returns an existing native payment without custody',async t=>{
 const f=await fixture(t),sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});f.connection.sendRawTransaction=deny;
 const service=createPairedClaimService({store:f.store,connection:f.connection,authority:new Proxy({},{get:deny})});let response;
 const route=createPairedTokenClaimRoutes({store:f.store,pairedClaimService:service,body:async()=>({generationId:f.intent.generationId}),referralSession:async()=>({wallet:f.intent.wallet,expiresAt:Date.now()+60000}),solanaCluster:'devnet',env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:f.intent.programId},originAllowed:()=>true,respond:(_res,status,data)=>{response={status,data};}});
 await route({method:'POST',headers:{}},{},new URL('http://app/api/tokens/'+f.intent.mint+'/paired-claim/creator'));
 assert.equal(response.status,200);assert.equal(response.data.status,'paid');assert.equal(response.data.amountUnits,'100');assert.equal(response.data.mint,f.intent.mint);assert.equal(response.data.kind,'creator');assert(!JSON.stringify(response).includes(f.original.transactionBase64));
});

test('same-original recovery verifies exact native payment after store reopen without another signer or send',async t=>{
 const f=await fixture(t),sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});await f.reopen();f.connection.sendRawTransaction=deny;
 const result=await transport(f).reconcile(pins(f));assert.equal(result.status,'paid');assert.equal(result.amountUnits,'100');assert.equal(result.quoteMint,f.intent.quoteMint);assert.equal(result.financialAdmission,false);assert(!JSON.stringify(result).includes(f.original.transactionBase64));
 const again=await transport(f).reconcile(pins(f));assert.equal(again.status,'paid');assert.equal((await f.journal.readIntent(pins(f))).phases.funding.original.transactionBase64,f.original.transactionBase64);
});

test('unknown native receipt stays pending with exact intended token units and never claims zero entitlement',async t=>{
 const f=await fixture(t),sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});f.connection.getTransaction=async()=>null;f.connection.sendRawTransaction=deny;
 const result=await transport(f).reconcile(pins(f));assert.equal(result.status,'verification-pending');assert.equal(result.intendedAmountUnits,'100');assert.equal(result.amountUnits,undefined);assert.equal((await f.journal.readIntent(pins(f))).status,'signing');
});

test('late full-wire archive lost acknowledgement cannot invoke raw send and is recoverable after reopen',async t=>{
 const f=await fixture(t),sign=await reserved(f),reservationId=sign.row.phases.funding.signing.reservationId;f.connection.sendRawTransaction=deny;
 faults.afterCommit=()=>{throw Error('LOST LATE ARCHIVE ACK');};
 await assert.rejects(transport(f).retainOriginal({...pins(f),reservationId,original:f.original}),/LOST/);await f.reopen();
 const result=await transport(f).reconcile(pins(f));assert.equal(result.status,'paid');assert.equal((await f.journal.readIntent(pins(f))).phases.funding.original.transactionBase64,f.original.transactionBase64);
});

test('service preserves wallet scope and known unavailability; signed or unknown originals prompt no new approval',async t=>{
 const f=await fixture(t);await prepared(f);const service=createPairedClaimService({store:f.store,connection:f.connection,authority:new Proxy({},{get:deny})}),session={wallet:f.intent.wallet,expiresAt:Date.now()+60000};
 const shown=await service.prepare({session,mint:f.intent.mint,kind:'creator',generationId:f.intent.generationId});assert.equal(shown.status,'execution-unavailable');assert.equal(shown.transactions,undefined);assert.equal(shown.intendedAmountUnits,'100');
 await assert.rejects(service.submit({session:{wallet:f.intent.authority,expiresAt:Date.now()+60000},generationId:f.intent.generationId,intentId:f.id,approvedTransactions:[{phase:'funding',transactionBase64:approval(f)}]}),/wallet|receiv/i);
 const sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});f.connection.getTransaction=async()=>null;f.connection.sendRawTransaction=deny;
 const pending=await service.prepare({session,mint:f.intent.mint,kind:'creator',generationId:f.intent.generationId});assert.equal(pending.status,'verification-pending');assert.equal(pending.transactions,undefined);
});

test('actual typed X route stays unavailable before source permits and refuses wrong mint wallet or X identity',async t=>{
 const f=await fixture(t,{kind:'x'});await prepared(f);f.connection.sendRawTransaction=deny;
 const service=createPairedXClaimService({store:f.store,connection:f.connection,authority:new Proxy({},{get:deny})});let response,wallet=f.intent.wallet,xUserId=f.intent.xUserId;
 const route=createPairedTokenClaimRoutes({store:f.store,pairedXClaimService:service,body:async()=>({generationId:f.intent.generationId,intentId:f.id}),referralSession:async()=>({wallet,expiresAt:Date.now()+60000}),xSession:async()=>({user:{id:xUserId}}),solanaCluster:'devnet',env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:f.intent.programId},originAllowed:()=>true,respond:(_res,status,data)=>{response={status,data};}});
 const request=async mint=>{await route({method:'POST',headers:{}},{},new URL('http://app/api/tokens/'+mint+'/paired-claim/x'));return response;};
 assert.equal((await request(f.intent.mint)).status,503);assert.equal(response.data.wallet,f.intent.wallet);assert.equal(response.data.financialAdmission,false);assert.equal(response.data.transactions,undefined);
 assert.equal((await request(f.intent.quoteMint)).status,409);wallet=f.intent.authority;assert.equal((await request(f.intent.mint)).status,409);wallet=f.intent.wallet;xUserId='999';assert.equal((await request(f.intent.mint)).status,409);
 assert.equal((await f.journal.readIntent(pins(f))).phases.funding.signing,undefined);
});

test('typed X funding recovery reports native vault funding as pending rather than a wallet payout',async t=>{
 const f=await fixture(t,{kind:'x'}),sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});f.connection.sendRawTransaction=deny;
 const service=createPairedXClaimService({store:f.store,connection:f.connection,authority:new Proxy({},{get:deny})});let response;
 const route=createPairedTokenClaimRoutes({store:f.store,pairedXClaimService:service,body:async()=>({generationId:f.intent.generationId,intentId:f.id}),referralSession:async()=>({wallet:f.intent.wallet,expiresAt:Date.now()+60000}),xSession:async()=>({user:{id:f.intent.xUserId}}),solanaCluster:'devnet',env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:f.intent.programId},originAllowed:()=>true,respond:(_res,status,data)=>{response={status,data};}});
 await route({method:'POST',headers:{}},{},new URL('http://app/api/tokens/'+f.intent.mint+'/paired-claim/x'));assert.equal(response.status,200);assert.equal(response.data.status,'verification-pending');assert.equal(response.data.amountUnits,undefined);assert.equal(response.data.intendedAmountUnits,'100');assert.equal(response.data.wallet,f.intent.wallet);assert.equal(response.data.xUserId,f.intent.xUserId);assert(!JSON.stringify(response).includes(f.original.transactionBase64));
});

test('transport drain joins the full native reconciliation promise before reporting completion',async t=>{
 const f=await fixture(t),sign=await reserved(f);await f.journal.archiveSigned({...pins(f),ticket:sign.ticket,original:f.original});
 const entered=Promise.withResolvers(),release=Promise.withResolvers();f.connection.getTransaction=async()=>{entered.resolve();return release.promise;};
 const own=transport(f),pending=own.reconcile(pins(f));await entered.promise;let done=false;const drained=own.drain().then(()=>done=true);
 try{await new Promise(setImmediate);assert.equal(done,false);}finally{release.resolve(null);}await pending;await drained;assert.equal(done,true);
});

test('after signer acknowledgement loss the exact wallet signature recovers full native bytes without replacement or another signer',async t=>{
 const f=await fixture(t);await reserved(f);await f.reopen();f.connection.sendRawTransaction=deny;
 const result=await transport(f).reconcile(pins(f));assert.equal(result.status,'paid');const row=await f.journal.readIntent(pins(f));assert.equal(row.phases.funding.original.transactionBase64,f.original.transactionBase64);assert.equal(row.phases.funding.transport,undefined);
});
