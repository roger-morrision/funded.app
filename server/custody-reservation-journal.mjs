import assert from 'node:assert/strict';
import bs58 from 'bs58';
import * as factory from './postgres-store.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {processLifecycle} from './process-lifecycle.mjs';
import {custodyHash,decodeCustodyWire,requireCustodyNativeQuote} from './custody-native-costs.mjs';
import {requireCustodyRepositoryCommit} from './postgres/custody-reservations.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {custodyAliasKey} from './custody-identities.mjs';
import {requireCustodyNativeTransport} from './custody-native-transport.mjs';
import {requireCustodyPayerBudgets,requireCustodyCommunityMintBudget,requireCustodyAgencyPriceBudget} from './custody-budget-policy.mjs';
import {evaluateCustodyResidentPolicy} from './custody-resident-policy.mjs';
import {evaluateCustodyPricePolicy} from './custody-price-policy.mjs';
import {custodyManagedFundingMutationKind} from './custody-managed-funding.mjs';

const mutations=new WeakMap(),reservations=new WeakMap(),originals=new WeakMap(),invocations=new WeakMap(),contributions=new WeakMap(),transports=new WeakMap();
const transition=(kind,work)=>{mutations.set(work,kind);return work;};
const payerLocks=(quote,authority)=>[...new Set([authority,...(quote?.payerLiabilities||[]).map(p=>p.payer),...(quote?.policy.agencyPriceBudget?[quote.policy.agencyPriceBudget.priceSigner]:[])])];
const scope=(request,quote)=>{const aliasKey=custodyAliasKey(request);return{genesisHash:request.genesisHash,authority:request.authority,payerKeys:payerLocks(quote,request.authority),reservationId:custodyHash({domain:'custody-original-v1',genesisHash:request.genesisHash,authority:request.authority,messageHash:decodeCustodyWire(request.transactionBase64).messageHash}),aliasKey,aliasKeys:[aliasKey,...(quote?.economicAliases||[]).map(a=>custodyAliasKey(request,a))]};};
const view=row=>({reservationId:row.reservationId,generationId:row.request.generationId,generationIdentityDigest:row.request.generationIdentityDigest,genesisHash:row.request.genesisHash,authority:row.request.authority,family:row.request.family,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,request:row.request,quote:row.quote,financialAdmission:false});
export function requireCustodyJournalMutation(work){const kind=mutations.get(work)||custodyManagedFundingMutationKind(work);assert(kind,'Actual private custody journal transition required.');return kind;}
export function requireCustodyReservation(value,pins){const saved=reservations.get(value);assert(saved,'Actual owned custody reservation capability required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual store owner differs.');else assert.equal(saved.descriptor[k],v,'Custody reservation pins differ.');return structuredClone(saved.descriptor);}
export function consumeCustodySigningReservation(value,pins){const saved=reservations.get(value),descriptor=requireCustodyReservation(value,pins);saved.check();assert(!saved.used,'Custody signing reservation already consumed.');saved.used=true;return descriptor;}
export function requireArchivedCustodyOriginal(value,pins){const saved=originals.get(value);assert(saved,'Actual acknowledged custody original archive required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual archive owner differs.');else assert.equal(saved.descriptor[k],v,'Custody original pins differ.');return structuredClone(saved.descriptor);}
function requireScoped(map,value,pins,label){const saved=map.get(value);assert(saved,'Actual owned custody '+label+' required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual owner differs.');else assert.equal(saved.descriptor[k],v,'Custody '+label+' pins differ.');return saved;}
export function requireCustodySignerInvocation(value,pins){return structuredClone(requireScoped(invocations,value,pins,'signer invocation').descriptor);}
// A committed invocation proves one-shot retention only. Physical key use still
// requires the fixed resident producer and actual generation signing permission.
export function consumeCustodySignerInvocation(value,pins){const saved=requireScoped(invocations,value,pins,'signer invocation');saved.check();assert(!saved.used,'Custody signer invocation already consumed.');saved.used=true;return structuredClone(saved.descriptor);}
export function requireArchivedCustodyContribution(value,pins){return structuredClone(requireScoped(contributions,value,pins,'signature contribution').descriptor);}
export function requireCustodyTransportReservation(value,pins){return structuredClone(requireScoped(transports,value,pins,'transport reservation').descriptor);}
export function consumeCustodyTransportReservation(value,pins){const saved=requireScoped(transports,value,pins,'transport reservation');saved.check();assert(!saved.used,'Custody transport reservation already consumed.');saved.used=true;return structuredClone(saved.descriptor);}
export function createCustodyReservationJournal({store,generation}){
 assert(typeof factory.requireOwnedCustodyReservationRepository==='function','Actual owned custody factory repository required.');
 const repo=factory.requireOwnedCustodyReservationRepository(store),identity=factory.requirePostgresStoreIdentity(store);repo.check();let stopped=false;const active=new Set();
 const accepting=()=>{assert(!stopped,'Custody journal admission stopped.');repo.check();};
 const run=(name,work)=>{const p=processLifecycle.runOperation('custody-'+name,work);active.add(p);void p.then(()=>active.delete(p),()=>active.delete(p));return p;};
 function archiveWriter(row){
  const locked={genesisHash:row.request.genesisHash,authority:row.request.authority,reservationId:row.reservationId},saved=structuredClone(row);
  const contributionCapability=(current,value)=>{const capability=Object.freeze({});contributions.set(capability,{repo,identity,descriptor:{...view(current),publicKey:value.publicKey,contribution:value}});return capability;};
  return Object.freeze({archiveContribution:input=>run('late-contribution',async()=>{
   const {publicKey,transactionBase64}=structuredClone(input),wire=decodeCustodyWire(transactionBase64);assert(wire.message.toString('base64')===saved.messageBase64&&same(wire.requiredSigners,saved.requiredSigners),'Exact reserved custody contribution required.');
   for(const prior of saved.walletContributions)assert(wire.signatures.some(s=>same(s,prior)),'Prior wallet contribution cannot change.');
   const signature=wire.signatures.find(s=>s.publicKey===publicKey);assert(signature,'Requested custody signer contribution absent.');
   const value={publicKey,signature:signature.signature,transactionBase64,messageHash:wire.messageHash,wireHash:wire.wireHash,requiredSigners:wire.requiredSigners,signatures:wire.signatures};
   const committed=await repo.transact(locked,transition('archive',({row:current})=>{
    assert(current?.messageHash===saved.messageHash&&current.signerInvocations?.some(s=>s.publicKey===publicKey),'Actual durable signer invocation required before contribution archive.');
    for(const sig of wire.signatures)assert(saved.walletContributions.some(s=>same(s,sig))||current.signerInvocations.some(s=>s.publicKey===sig.publicKey),'Unreserved custody signer contribution.');
    const prior=current.contributions?.find(c=>c.publicKey===publicKey);if(prior){assert(same(prior,value),'Custody signature contribution cannot change.');return{row:current};}
    current.contributions=[...(current.contributions||[]),value];current.revision++;return{row:current};
   }));const readback=requireCustodyRepositoryCommit(committed.receipt,repo),retained=readback.contributions.find(c=>c.publicKey===publicKey);assert(same(retained,value),'Custody contribution readback differs.');return{row:readback,contribution:contributionCapability(readback,retained)};
  }),archive:input=>run('late-original',async()=>{
   const original=structuredClone(input),wire=decodeCustodyWire(original.transactionBase64);assert(wire.message.toString('base64')===saved.messageBase64&&same(wire.requiredSigners,saved.requiredSigners)&&wire.signatures.length===wire.requiredSigners.length,'Complete exact custody original signatures required.');
   for(const prior of saved.walletContributions)assert(wire.signatures.some(s=>same(s,prior)),'Prior wallet contribution cannot change.');
   const value={transactionBase64:original.transactionBase64,messageHash:wire.messageHash,wireHash:wire.wireHash,signature:wire.signatures[0].signature,requiredSigners:wire.requiredSigners,signatures:wire.signatures};
   const committed=await repo.transact(locked,transition('archive',({row:current})=>{assert(current?.signing&&current.messageHash===saved.messageHash,'Captured custody original writer changed.');for(const contribution of current.contributions||[])assert(wire.signatures.some(s=>s.publicKey===contribution.publicKey&&s.signature===contribution.signature),'Full original must preserve every retained custody signature.');if(current.original){assert(same(current.original,value),'Custody signed original cannot change.');return{row:current};}current.original=value;current.revision++;return{row:current};}));
   const readback=requireCustodyRepositoryCommit(committed.receipt,repo);assert(same(readback.original,value),'Custody full original readback differs.');const capability=Object.freeze({});originals.set(capability,{repo,identity,descriptor:{...view(readback),original:readback.original}});return{row:readback,original:capability};
  })});
 }
 return Object.freeze({
  reserve:p=>run('reserve',async()=>{
   accepting();const request=structuredClone(p.request),quote=requireCustodyNativeQuote(p.quote,{store,requestHash:custodyHash(request)}),locked=scope(request,quote);let created=false;
   const committed=await repo.transact(locked,transition('reserve',({row,alias,metadata,databaseNow})=>{
    if(row){assert(row.economicHash===quote.economicHash&&row.messageHash===quote.messageHash,'Custody alias/original economic intent cannot change.');return{row};}
    assert(!alias,'Custody action already has a permanent original.');const floor=Math.max(0,...metadata.map(r=>r.terminalSlot||0));assert(quote.balance.slot>=floor,'Fresh balance must include all native terminal slots.');
    assert(!metadata.some(r=>r.resourceKey===request.resourceKey&&r.terminalSlot===null&&(quote.policy.resourceMode!=='shared'||r.resourceMode!=='shared')),'Unresolved custody resource already reserved.');
    requireCustodyPayerBudgets({liabilities:quote.payerLiabilities,balances:quote.payerBalances,metadata,includeNew:true});const amount=BigInt(quote.maximumAuthorityDebitLamports);
    requireCustodyCommunityMintBudget({request,policy:quote.policy,metadata,maximumDebitLamports:quote.maximumAuthorityDebitLamports});
    requireCustodyAgencyPriceBudget({budget:quote.policy.agencyPriceBudget,metadata,databaseNow});
    if(request.family==='developer'){const spent=metadata.filter(r=>r.family==='developer'&&(r.terminalSlot===null||r.terminalAt>=databaseNow-86400000)).reduce((n,r)=>n+BigInt(r.maximumAuthorityDebitLamports),0n);assert(spent+amount<=20000000n,'Developer rolling custody budget exhausted.');}
    const references=locked.aliasKeys.map(aliasKey=>({aliasKey,reservationId:locked.reservationId,generationId:request.generationId,family:request.family,intentId:request.intentId,intentHash:request.intentHash,phase:request.phase}));created=true;
    return{row:{version:1,reservationId:locked.reservationId,request,requestHash:quote.requestHash,economicHash:quote.economicHash,messageHash:quote.messageHash,messageBase64:quote.messageBase64,requiredSigners:quote.requiredSigners,walletContributions:quote.walletContributions,quote,maximumAuthorityDebitLamports:quote.maximumAuthorityDebitLamports,reservedAt:databaseNow,signing:{consumed:true,messageHash:quote.messageHash,reservedAt:databaseNow},aliases:references,revision:1},aliases:references};
   }));
   const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let reservation;
   if(created){reservation=Object.freeze({});reservations.set(reservation,{identity,used:false,check:accepting,descriptor:view(row)});}
   return{row,...(reservation?{reservation}:{}),archiveWriter:archiveWriter(row)};
  }),
  readOriginal:p=>run('read',()=>repo.read(structuredClone(p))),
  assembleOriginal:p=>run('assemble-original',async()=>{
   const row=await repo.read(structuredClone(p));assert(row?.signing,'Actual retained custody reservation required.');if(row.original)return archiveWriter(row).archive({transactionBase64:row.original.transactionBase64});
   const wire=decodeCustodyWire(row.request.transactionBase64),known=new Map(),put=s=>{assert(!known.has(s.publicKey)||known.get(s.publicKey)===s.signature,'Retained custody signature contributions differ.');known.set(s.publicKey,s.signature);};
   assert(wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64&&same(wire.requiredSigners,row.requiredSigners),'Reserved original message changed.');wire.signatures.forEach(put);
   for(const retained of row.contributions||[]){const partial=decodeCustodyWire(retained.transactionBase64);assert(partial.messageHash===row.messageHash&&partial.wireHash===retained.wireHash&&same(partial.requiredSigners,row.requiredSigners)&&partial.signatures.some(s=>s.publicKey===retained.publicKey&&s.signature===retained.signature),'Actual retained signature contribution differs.');partial.signatures.forEach(put);}
   wire.transaction.signatures=wire.requiredSigners.map(publicKey=>{assert(known.has(publicKey),'Missing retained contribution; complete original unavailable.');return Uint8Array.from(bs58.decode(known.get(publicKey)));});
   return archiveWriter(row).archive({transactionBase64:Buffer.from(wire.transaction.serialize()).toString('base64')});
  }),
  beginSignerInvocation:p=>run('signer-invocation',async()=>{
   accepting();const {policy,...input}=p,{publicKey,...locked}=structuredClone(input);locked.payerKeys=[...(locked.payerKeys||[]),publicKey];let created=false;
   const committed=await repo.transact(locked,transition('invocation',({row,metadata,databaseNow})=>{
    assert(row?.signing&&row.requiredSigners.includes(publicKey)&&!row.walletContributions.some(s=>s.publicKey===publicKey),'Actual missing required custody signer, not an existing wallet contribution, required.');
    if(row.signerInvocations?.some(s=>s.publicKey===publicKey))return{row};assert(!row.original&&!row.terminal,'Retained original cannot acquire another signer invocation.');
    let decision;if(row.quote.activeGeneration){const evaluate=row.request.adapter.kind==='agency-buyback-v1'&&publicKey===row.quote.policy.agencyPriceBudget?.priceSigner?evaluateCustodyPricePolicy:evaluateCustodyResidentPolicy;decision=evaluate(policy,{store,publicKey,reservationId:row.reservationId,messageHash:row.messageHash,quoteHash:custodyHash(row.quote),metadata,databaseNow});}else assert(policy===undefined,'Inactive engineering reservation cannot adopt resident policy.');
    row.signerInvocations=[...(row.signerInvocations||[]),{publicKey,messageHash:row.messageHash,startedAt:databaseNow,policyChecked:Boolean(decision),...(decision?{policy:decision}:{})}];row.revision++;created=true;return{row};
   }));const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let invocation;
   if(created){invocation=Object.freeze({});invocations.set(invocation,{identity,check:accepting,used:false,descriptor:{...view(row),publicKey,invocation:row.signerInvocations.find(s=>s.publicKey===publicKey)}});}
   return{row,...(invocation?{invocation}:{}),archiveWriter:archiveWriter(row)};
  }),
  recoverContribution:p=>run('contribution-recovery',async()=>{
   accepting();const {publicKey,...locked}=structuredClone(p),row=await repo.read(locked),value=row?.contributions?.find(c=>c.publicKey===publicKey);assert(value&&row.signerInvocations?.some(s=>s.publicKey===publicKey),'Actual retained custody signature contribution required.');const wire=decodeCustodyWire(value.transactionBase64);assert(wire.messageHash===row.messageHash&&wire.wireHash===value.wireHash&&wire.signatures.some(s=>s.publicKey===publicKey&&s.signature===value.signature));for(const prior of row.walletContributions)assert(wire.signatures.some(s=>same(s,prior)));const capability=Object.freeze({});contributions.set(capability,{repo,identity,descriptor:{...view(row),publicKey,contribution:value}});return{row,contribution:capability};
  }),
  captureArchiveWriter:p=>run('capture-archive',async()=>{accepting();const row=await repo.read(structuredClone(p));assert(row?.signing,'Actual saved custody reservation required.');return archiveWriter(row);}),
  recoverOriginal:p=>run('original-recovery',async()=>{accepting();const row=await repo.read(structuredClone(p));assert(row?.original,'Actual retained custody original required.');const wire=decodeCustodyWire(row.original.transactionBase64);assert(wire.messageHash===row.messageHash&&wire.wireHash===row.original.wireHash&&wire.signatures.length===wire.requiredSigners.length,'Retained custody original differs.');for(const prior of row.walletContributions)assert(wire.signatures.some(s=>same(s,prior)));const cap=Object.freeze({});originals.set(cap,{repo,identity,descriptor:{...view(row),original:row.original}});return{row,original:cap};}),
  reserveTransport:p=>run('transport-reservation',async()=>{
   accepting();const original=requireArchivedCustodyOriginal(p.original,{store}),fresh=requireCustodyNativeTransport(p.preflight,{store,reservationId:original.reservationId,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature,quoteHash:custodyHash(original.quote)});let created=false;
   const committed=await repo.transact({genesisHash:original.genesisHash,authority:original.authority,reservationId:original.reservationId,payerKeys:payerLocks(original.quote,original.authority)},transition('transport',({row,metadata,databaseNow})=>{
    assert(row?.original&&same(row.original,original.original),'Actual retained custody original changed.');if(row.transport||row.terminal)return{row};
    assert(fresh.balance.authority===row.request.authority&&fresh.balance.slot>=Math.max(0,...metadata.map(r=>r.terminalSlot||0)),'Transport balance must include all native terminal slots.');
    requireCustodyPayerBudgets({liabilities:row.quote.payerLiabilities,balances:fresh.payerBalances,metadata,includeNew:false});
    if(row.quote.policy.agencyPriceBudget)assert(fresh.policy.agencyPriceBudget,'Actual price policy cannot disappear before transport.');requireCustodyAgencyPriceBudget({budget:fresh.policy.agencyPriceBudget,metadata,databaseNow,includeNew:false});
    row.transport={messageHash:row.messageHash,wireHash:row.original.wireHash,signature:row.original.signature,reservedAt:databaseNow,status:'reserved'};row.revision++;created=true;return{row};
   }));const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let permit;if(created){permit=Object.freeze({});transports.set(permit,{identity,check:accepting,used:false,descriptor:{...view(row),wireHash:row.original.wireHash,signature:row.original.signature,transport:row.transport}});}return{row,...(permit?{permit}:{})};
  }),
  recordTransportOutcome:p=>run('transport-outcome',async()=>{
   accepting();const saved=requireScoped(transports,p.permit,{store},'transport reservation'),descriptor=saved.descriptor;assert(saved.used&&['submitted','uncertain'].includes(p.outcome),'Consumed one-send reservation and exact outcome required.');if(p.outcome==='submitted')assert.equal(p.signature,descriptor.signature,'Transport acknowledgement signature differs.');
   const committed=await repo.transact({genesisHash:descriptor.genesisHash,authority:descriptor.authority,reservationId:descriptor.reservationId},transition('transport',({row})=>{assert(row?.transport&&same({...row.transport,status:descriptor.transport.status},descriptor.transport),'Permanent transport identity differs.');if(row.transport.status!=='reserved'){assert.equal(row.transport.status,p.outcome,'Transport outcome cannot change.');return{row};}row.transport.status=p.outcome;row.revision++;return{row};}));return requireCustodyRepositoryCommit(committed.receipt,repo);
  }),
  publishTerminal:p=>run('native-terminal',async()=>{
   accepting();const original=requireArchivedCustodyOriginal(p.original,{store}),proof=requireCustodyNativeTerminal(p.proof,{store,reservationId:original.reservationId,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature});
   const committed=await repo.transact({genesisHash:original.genesisHash,authority:original.authority,reservationId:original.reservationId,payerKeys:payerLocks(original.quote,original.authority)},transition('terminal',({row,metadata,databaseNow})=>{
    assert(row?.original&&row.original.wireHash===proof.wireHash&&custodyHash(row.quote)===proof.quoteHash,'Native terminal belongs to a different custody quote/original.');
    assert(proof.authorityBalance.authority===row.request.authority&&proof.authorityBalance.slot>=Math.max(proof.transactionSlot,...metadata.map(r=>r.terminalSlot||0)),'Finalized custody balance must include every concurrent terminal slot.');
    for(const payer of row.quote.payerLiabilities)assert(proof.payerBalances?.some(b=>b.authority===payer.payer&&b.slot>=Math.max(proof.transactionSlot,...metadata.filter(r=>r.payerLiabilities?.some(p=>p.payer===payer.payer)||r.authority===payer.payer).map(r=>r.terminalSlot||0))),'Every custody payer needs a covering finalized native bank.');
    if(row.terminal){assert.equal(row.terminal.proofHash,proof.proofHash,'Native custody terminal cannot change.');return{row};}
    row.terminal={...proof,recordedAt:databaseNow};row.revision++;return{row};
   }));return requireCustodyRepositoryCommit(committed.receipt,repo);
  }),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);await repo.drain();}
 });
}
