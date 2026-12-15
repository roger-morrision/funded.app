import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {DEFAULT_AGENCY_RULES} from '../config/agency-rules.js';
import {devnetGenerationDigest as hash,devnetGenerationDigests} from '../server/devnet-generation-policy.mjs';
const api=await import('../server/custody-promotion-billing-source.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('promotion billing source refuses copied residents and injected provider callbacks without reading getters',()=>{
 assert.equal(typeof api.createCustodyPromotionBillingSource,'function');let reads=0;
 const options={custodyResident:{}};Object.defineProperty(options,'fetch',{enumerable:true,get(){reads++;throw Error('CALLER FETCH');}});
 assert.throws(()=>api.createCustodyPromotionBillingSource(options),/exact|fields/i);
 assert.throws(()=>api.createCustodyPromotionBillingSource({custodyResident:{}}),/actual|private|resident/i);assert.equal(reads,0);
});

test('promotion billing receipts and mutation recognizers reject serialized grants before inspecting caller pins',()=>{
 assert.equal(typeof api.requireCustodyPromotionBillingSource,'function');assert.equal(typeof api.requireCustodyPromotionBillingMutation,'function');let reads=0;
 const pins={};Object.defineProperty(pins,'context',{enumerable:true,get(){reads++;throw Error('CALLER PINS');}});
 for(const value of [{},{verified:true,financialAdmission:true},null])assert.throws(()=>api.requireCustodyPromotionBillingSource(value,pins),/actual|private|source/i);
 assert.throws(()=>api.requireCustodyPromotionBillingMutation(()=>({row:{}})),/actual|private|transition/i);assert.equal(reads,0);
});

test('promotion billing loading rejects copied context before optional provider configuration accessors',async()=>{
 assert.equal(typeof api.loadCustodyPromotionBillingSource,'function');let reads=0;const context={};Object.defineProperty(context,'env',{get(){reads++;throw Error('CONFIG');}});
 await assert.rejects(api.loadCustodyPromotionBillingSource({context,intentId:'a'.repeat(64)}),/actual|private|context|exact/i);assert.equal(reads,0);
});

async function logical(t){
 // Privileged loader-owned owners, repository receipts, native funding and
 // HTTP observations. Real production transition logic/event hashes run here;
 // these tests do not qualify actual PostgreSQL, RPC or provider provenance.
 const mint=String(Keypair.generate().publicKey),authority=String(Keypair.generate().publicKey),programId=String(Keypair.generate().publicKey),recipient=String(Keypair.generate().publicKey),policy={generation:{generationId:'logical-billing',genesisHash:SOLANA_GENESIS.devnet,deployment:{programId,programDataSha256:'a'.repeat(64),authority}},runtimeRelease:{logical:true}},digests=devnetGenerationDigests(policy),sourceHash='b'.repeat(64),promotion={promotionReceiptHash:'c'.repeat(64)},rules=structuredClone(DEFAULT_AGENCY_RULES),now=Date.now()-10000;
 const source={descriptor:{sourceHash,promotion},terms:{creator:authority,promotionAgency:{revision:'1',promotionRecipient:recipient,rules}}},collection={mint,signature:'collect',custodyReservationId:'d'.repeat(64)},settlement={mint,status:'finalized',collectionSignature:'collect',settlementSignature:'settle',custodyReservationId:'e'.repeat(64),slot:91,allocationPlan:{exact:true}};
 const state={valid:true,configReads:0,outboxReads:0,httpReads:0,privateReads:0,transitions:[],rows:new Map(),now,httpFault:false,postId:'123',policy,source,mint,sequence:0,amount:'100',projection:{launches:{[mint]:{mint}},devnetGenerationSources:{['protected-v3-launch:'+mint]:{sourceHash}},collections:{collect:collection},v3Settlements:{collect:settlement}},config:{version:1,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,generationId:policy.generation.generationId,programId,programDataSha256:'a'.repeat(64),apiOrigin:'https://api.x.com',publicOrigin:'https://funded.vip',outboxAccount:'fundedvip',accountId:'777',handle:'fundedvip'}};
 const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet},store={read:async()=>structuredClone(state.projection)},env={FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_V3_AGENCY_ENABLED:'true'},rewardStore={},bootstrap={},identity={},generation={assertStoreBindings(){assert(state.valid);},assertReleaseCurrent:async()=>{assert(state.valid);},publicDescriptor:()=>digests},context={store,connection,env,policy,rewardStore,custodyBootstrap:bootstrap},resident={assertCurrent:async()=>{}},actual={store,generation,policy,rewardStore};
 state.owner={context,store,policy};state.actual=actual;state.context=context;state.store=store;state.generation=generation;state.connection=connection;state.identity=identity;state.resident=resident;state.bootstrap=bootstrap;state.wrapper={store,generation,connection,identity,policy,binding:digests};state.repos={};
 state.funding=()=>({verified:true,cluster:'devnet',programDataSha256:'a'.repeat(64),launch:{name:'Logical',symbol:'LOG'},vault:recipient,slot:100,promotionRecipientReady:true,policyFingerprint:'f'.repeat(64),proofs:[{signature:'3'.repeat(87),slot:90,cluster:'devnet',commitment:'finalized',verified:true},{signature:'4'.repeat(87),slot:91,cluster:'devnet',commitment:'finalized',verified:true}],agentRemaining:[s.amount],policy:{selectedMask:7,configRevision:1n,promotionRecipient:recipient,rules:{...rules,source:'on-chain-snapshot'},promotionSequence:s.sequence,agentSpent:[0n],withdrawnLamports:[0n,0n,0n,0n,0n,0n,0n,0n],paidLamports:[0n,0n,0n,0n,0n,0n,0n,1000n],agentTargets:[BigInt(s.amount)],lastPromotionAt:0n}});
 const controlURL='data:text/javascript,'+encodeURIComponent('export const s={};')+'#'+crypto.randomUUID();Object.assign((await import(controlURL)).s,state);const s=(await import(controlURL)).s;
 const shim='data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import {s} from ${JSON.stringify(controlURL)};
 const preparationReceipts=new WeakMap(),outboxReceipts=new WeakMap(),sourceCaps=new WeakSet();
 export function requireDevnetGenerationCustodyResident(v){assert(s.valid&&v===s.resident,'Actual private resident');return s.actual;}
 export function requireDevnetGenerationAdmission(v){assert(s.valid&&v===s.generation,'Actual private generation');return s.owner;}
 export function requireDevnetGenerationRegistryContext(v){assert(s.valid&&v===s.context,'Actual private context');return v;}
 export function requireDevnetGenerationCustodyBootstrap(v){assert(v===s.bootstrap);return{policy:s.policy,env:s.context.env,connection:s.connection,rewardStore:s.context.rewardStore};}
 export function assertDevnetGenerationCustodyBootstrapCurrent(v,c){assert(v===s.bootstrap&&c===s.context);}
 export function requirePostgresStoreIdentity(v){assert(v===s.store);return s.identity;}
 export function requirePostgresStoreIsolation(v){assert(v===s.store);return{component:'custody',policy:s.policy};}
 export function requireOwnedCustodyPreparationRepository(v){assert(v===s.store);return s.repos.preparations;}
 export function requireOwnedAgencyDeliveryOutboxRepository(v){assert(v===s.store);return s.repos.outbox;}
 export function requireOwnedCustodyReservationRepository(v){assert(v===s.store);return s.repos.reservations;}
 export function requireCustodyPreparationCommit(r,p){const saved=preparationReceipts.get(r);assert(saved?.repo===p);return structuredClone(saved.value);}
 const snap=id=>({preparationId:id,row:structuredClone(s.rows.get(id)||null),partials:[],aliases:[],databaseNow:s.now});
 s.repos.preparations={async read({preparationId:id}){s.privateReads++;const value=snap(id),receipt={};preparationReceipts.set(receipt,{repo:this,value});return{...value,receipt};},async transact({preparationId:id},work){s.transitions.push(s.module.requireCustodyPromotionBillingMutation(work));const out=await work(snap(id));if(s.rows.has(id))assert.deepEqual(out.row,s.rows.get(id));else s.rows.set(id,structuredClone(out.row));return this.read({preparationId:id});}};
 s.repos.outbox={async read(){s.outboxReads++;const intent=[...s.rows.values()].find(r=>r.kind==='agency-promotion-billing-intent-v1'),value={row:{event:structuredClone(intent.event),status:s.outboxStatus||'posted',result:{id:s.postId,url:'https://x.com/i/web/status/'+s.postId}},databaseNow:s.now},receipt={};outboxReceipts.set(receipt,{repo:this,value});return{...value,receipt};}};
 export function requireAgencyDeliveryOutboxSnapshot(r,p){const saved=outboxReceipts.get(r);assert(saved?.repo===p);return structuredClone(saved.value);}
 s.repos.reservations={async read({reservationId}){const collection=s.projection.collections.collect,settlement=s.projection.v3Settlements.collect,isCollection=reservationId===collection.custodyReservationId,record=isCollection?collection:settlement;assert(isCollection||reservationId===settlement.custodyReservationId);return{reservationId,original:{signature:isCollection?collection.signature:settlement.settlementSignature},terminal:{outcome:'succeeded',nativeEvidence:{kind:isCollection?'exact-pump-curve-sol-collection-v1':'exact-v3-settlement-sol-v1',source:{sourceHash:s.source.descriptor.sourceHash,promotion:s.source.descriptor.promotion,collectionHash:s.hash(collection)},collection,allocationPlan:settlement.allocationPlan,proof:{signature:settlement.settlementSignature,mint:s.mint,slot:settlement.slot}}},request:{generationId:s.policy.generation.generationId,generationIdentityDigest:s.digests.generationIdentityDigest,genesisHash:s.policy.generation.genesisHash,authority:s.policy.generation.deployment.authority,sources:[{kind:'protected-v3-launch',mint:s.mint,sourceHash:s.source.descriptor.sourceHash}]}};}};
 export async function verifyPromotionSourceEligibility(){const cap={};sourceCaps.add(cap);return cap;}export function requirePromotionSourceEligibility(c){assert(sourceCaps.has(c));return structuredClone(s.source);}
 export async function readAgencyMintContext(){return s.funding();}
 export async function readSolCreditLamportsV3(){return s.credits||Array(8).fill(0n);}
 export function readAgencyDeliveryConfiguration(){s.configReads++;return structuredClone(s.config);}export function readAgencyDeliveryCredential(){return'LOGICAL-NOT-A-CREDENTIAL';}
 export async function readAgencyProviderJSON({resource}){s.httpReads++;if(s.httpFault)throw Error('logical provider unavailable');const intent=[...s.rows.values()].find(r=>r.kind==='agency-promotion-billing-intent-v1');if(resource!=='account'&&s.changeAfterProvider)s.postId='456';return{data:resource==='account'?{id:s.config.accountId,username:s.config.handle}:{id:resource,author_id:s.config.accountId,text:intent.event.text,created_at:new Date(s.now+1000).toISOString()}};}
 `);
 const target=new URL('../server/custody-promotion-billing-source.mjs?logical='+crypto.randomUUID(),import.meta.url).href,replacements=new Set(['./devnet-generation-custody.mjs','./devnet-generation-admission.mjs','./devnet-generation-registry.mjs','./postgres-store.mjs','./postgres/custody-preparations.mjs','./postgres/agency-delivery-outbox.mjs','./custody-launch-promotion-source.mjs','./agency-mint-context.mjs','./custody-agency-delivery-config.mjs','./custody-agency-delivery-http.mjs','../agency-mint-router-v3.js']);
 const hook=registerHooks({resolve(specifier,c,next){return c.parentURL===target&&replacements.has(specifier)?{url:shim,shortCircuit:true}:next(specifier,c);}});t.after(()=>hook.deregister());s.hash=hash;s.digests=digests;s.module=await import(target);return{...s,state:s,module:s.module,create:()=>s.module.createCustodyPromotionBillingSource({custodyResident:resident})};
}

test('logical billing captures the whole original agent0 allocation once and never resizes after more funding or restart',async t=>{
 const f=await logical(t),producer=f.create(),first=await producer.captureIntent({mint:f.mint});assert.equal(first.intent.amountLamports,'100');assert.equal(f.state.outboxReads,0);assert.equal(f.state.httpReads,0);
 f.state.amount='250';const next=await f.create().captureIntent({mint:f.mint});assert.deepEqual(next,first);assert.equal(f.state.rows.size,1);assert(f.state.transitions.every(k=>k==='prepare'));
 const recovered=await producer.recover({intentId:first.intent.preparationId});assert.equal(recovered.status,'original-only');assert.equal(recovered.intent.amountLamports,'100');assert.equal(recovered.financialAdmission,false);assert.equal(f.state.httpReads,0);
});

test('logical billing optional default-off refuses before configuration native repository or outbox work',async t=>{
 const f=await logical(t);delete f.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED;assert.throws(f.create,/disabled/i);assert.equal(f.state.configReads,0);assert.equal(f.state.privateReads,0);assert.equal(f.state.outboxReads,0);
});

test('logical billing binds the first owned post before provider failure and refuses replacement after restart',async t=>{
 const f=await logical(t),producer=f.create(),{intent}=await producer.captureIntent({mint:f.mint});f.state.httpFault=true;
 await assert.rejects(producer.loadDelivery({intentId:intent.preparationId}),/provider unavailable/);const calls=f.state.httpReads;f.state.httpFault=false;f.state.postId='456';
 await assert.rejects(f.create().loadDelivery({intentId:intent.preparationId}),/retained|original|post/i);assert.equal(f.state.httpReads,calls,'A changed post must fail before another provider call');
});

test('logical billing joins exact provider and owned outbox originals into an opaque same-owner receipt only',async t=>{
 const f=await logical(t),producer=f.create(),{intent}=await producer.captureIntent({mint:f.mint}),cap=await producer.loadDelivery({intentId:intent.preparationId}),pins={context:f.wrapper,intentId:intent.preparationId,mint:f.mint,sourceHash:intent.sourceHash};
 // Both wrappers normalize through full actual owner guards; wrapper object
 // identity is not a substitute for actual registry/store/generation identity.
 assert.equal(f.module.requireCustodyPromotionBillingSource(cap,pins).intent.preparationId,intent.preparationId);
 const original=await f.module.loadCustodyPromotionBillingSource({context:f.wrapper,intentId:intent.preparationId}),facts=f.module.requireCustodyPromotionBillingSource(original,pins);
 assert.equal(facts.delivery.postId,'123');assert.equal(facts.intent.amountLamports,'100');assert.equal(facts.signingAllowed,false);assert.equal(facts.transportAllowed,false);assert.equal(facts.financialAdmission,false);
 facts.intent.amountLamports='999';assert.equal(f.module.requireCustodyPromotionBillingSource(original,pins).intent.amountLamports,'100');
 assert.throws(()=>f.module.requireCustodyPromotionBillingSource({...original},pins),/actual private/i);f.state.valid=false;assert.throws(()=>f.module.requireCustodyPromotionBillingSource(original,pins));
});

test('logical billing retained recovery survives provider outage without HTTP outbox reads writes or new observation',async t=>{
 const f=await logical(t),producer=f.create(),{intent}=await producer.captureIntent({mint:f.mint});await producer.loadDelivery({intentId:intent.preparationId});
 assert.equal(typeof f.module.recoverCustodyPromotionBillingSource,'function');const counts={http:f.state.httpReads,outbox:f.state.outboxReads,writes:f.state.transitions.length};f.state.httpFault=true;
 const cap=await f.module.recoverCustodyPromotionBillingSource({context:f.wrapper,intentId:intent.preparationId}),facts=f.module.requireCustodyPromotionBillingSource(cap,{context:f.wrapper,intentId:intent.preparationId,mint:f.mint,sourceHash:intent.sourceHash});
 assert.equal(facts.recoveryOnly,true);assert.equal(facts.delivery.postId,'123');assert.equal(facts.intent.amountLamports,'100');assert.deepEqual({http:f.state.httpReads,outbox:f.state.outboxReads,writes:f.state.transitions.length},counts);
});

test('logical billing refuses active or uncertain legacy originals without creating a replacement',async t=>{
 for(const table of ['v3AgencyPromotions','v3AgencyExecutions']){const f=await logical(t);f.state.projection[table]={original:{mint:f.mint,status:'uncertain',intent:{mint:f.mint}}};await assert.rejects(f.create().captureIntent({mint:f.mint}),/legacy.*original/i);assert.equal(f.state.rows.size,0);assert.equal(f.state.httpReads,0);assert.equal(f.state.outboxReads,0);}
});

test('logical billing cannot bind a pending outbox ACK or change the first post during provider observation',async t=>{
 for(const fault of ['pending','changed']){const f=await logical(t),p=f.create(),{intent}=await p.captureIntent({mint:f.mint});if(fault==='pending')f.state.outboxStatus='pending';else f.state.changeAfterProvider=true;
  await assert.rejects(p.loadDelivery({intentId:intent.preparationId}),/outbox|original/i);assert.equal([...f.state.rows.values()].filter(r=>r.kind==='agency-promotion-billing-delivery-v1').length,0);assert.equal([...f.state.rows.values()].filter(r=>r.kind==='agency-promotion-billing-post-v1').length,fault==='pending'?0:1);if(fault==='pending')assert.equal(f.state.httpReads,0);
 }
});

test('logical billing historical recovery rederives saved delivery hash and refuses missing or edited receipt',async t=>{
 for(const fault of ['missing','hash','text']){const f=await logical(t),p=f.create(),{intent}=await p.captureIntent({mint:f.mint});await p.loadDelivery({intentId:intent.preparationId});const entry=[...f.state.rows.entries()].find(([,r])=>r.kind==='agency-promotion-billing-delivery-v1');
  if(fault==='missing')f.state.rows.delete(entry[0]);else if(fault==='hash')entry[1].deliveryHash='9'.repeat(64);else entry[1].delivery.text+=' replaced';const calls=f.state.httpReads;
  await assert.rejects(f.module.recoverCustodyPromotionBillingSource({context:f.wrapper,intentId:intent.preparationId}));assert.equal(f.state.httpReads,calls);
 }
});

test('logical billing refuses unqualified native credit funding before any new intent outbox or provider work',async t=>{
 const f=await logical(t);f.state.credits=[0n,0n,0n,0n,0n,0n,0n,1n];await assert.rejects(f.create().captureIntent({mint:f.mint}),/credit/i);assert.equal(f.state.rows.size,0);assert.equal(f.state.outboxReads,0);assert.equal(f.state.httpReads,0);
});

test('logical billing retains the original collection-funded intent after later native credit without repricing',async t=>{
 const f=await logical(t),p=f.create(),first=await p.captureIntent({mint:f.mint});f.state.credits=[0n,0n,0n,0n,0n,0n,0n,300n];f.state.amount='200';
 assert.deepEqual(await f.create().captureIntent({mint:f.mint}),first);assert.equal(f.state.rows.size,1);assert.equal(f.state.httpReads,0);assert.equal(f.state.outboxReads,0);
});

test('logical billing capability rejects every foreign native wrapper after normalizing a genuine same-owner wrapper',async t=>{
 const f=await logical(t),p=f.create(),{intent}=await p.captureIntent({mint:f.mint}),cap=await p.loadDelivery({intentId:intent.preparationId}),pins={context:{...f.wrapper},intentId:intent.preparationId,mint:f.mint,sourceHash:intent.sourceHash};
 assert.equal(f.module.requireCustodyPromotionBillingSource(cap,pins).intent.preparationId,intent.preparationId);
 for(const name of ['store','generation','connection','identity','policy','binding'])assert.throws(()=>f.module.requireCustodyPromotionBillingSource(cap,{...pins,context:{...f.wrapper,[name]:{}}}));
});

test('logical billing refuses every legacy original including finalized succeeded and unknown labels without proved migration',async t=>{
 for(const table of ['v3AgencyPromotions','v3AgencyExecutions'])for(const status of ['finalized','succeeded','future-unrecognized-terminal',null]){
  const f=await logical(t),row={mint:f.mint,status,signature:'4'.repeat(87),intent:{mint:f.mint,sequence:0,amount:'100'},original:{signature:'4'.repeat(87)}},saved=structuredClone(row);f.state.projection[table]={original:row};
  await assert.rejects(f.create().captureIntent({mint:f.mint}),/legacy.*original/i);assert.deepEqual(f.state.projection[table].original,saved);assert.equal(f.state.rows.size,0);assert.equal(f.state.outboxReads,0);assert.equal(f.state.httpReads,0);
 }
});

test('logical billing retains a captured original and refuses legacy mint keys despite relabeled or missing row fields before provider observation',async t=>{
 for(const table of ['v3AgencyPromotions','v3AgencyExecutions'])for(const row of [{mint:'relabeled',intent:{mint:'relabeled'},status:'finalized'},null]){
  const f=await logical(t),producer=f.create(),{intent}=await producer.captureIntent({mint:f.mint}),key=`agency:${f.mint}:0:0`;f.state.projection[table]={[key]:structuredClone(row)};
  await assert.rejects(producer.loadDelivery({intentId:intent.preparationId}),/legacy.*original/i);assert.deepEqual(f.state.projection[table][key],row);assert.equal(f.state.rows.size,1);assert.deepEqual(f.state.rows.get(intent.preparationId),intent);assert.equal(f.state.outboxReads,0);assert.equal(f.state.httpReads,0);
 }
});
