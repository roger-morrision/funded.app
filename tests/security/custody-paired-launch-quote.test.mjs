// Portable logic only. Hooks replace owner, mount, factory and bank checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_SDK} from '@pump-fun/pump-sdk';
import {canonicalGenerationJSON} from '../../server/devnet-generation-policy.mjs';
import {pairedLaunchFixture,sha,point,setTable} from '../helpers/paired-launch-wire-fixture.mjs';
import {metadataStatementHash} from '../../atomic-launch-authorization.js';
import {custodyHash} from '../../server/custody-native-costs.mjs';
import {buildUnsignedPairedLaunch,verifyRetainedPairedLaunchWire} from '../../server/custody-paired-launch-wire.mjs';
const issuerUrl=new URL('../../server/custody-paired-launch-quote.mjs?fixture',import.meta.url).href;
const sqlUrl=new URL('../../server/postgres/paired-launch-quotes.mjs?fixture',import.meta.url).href;
const mock=Symbol.for('paired.quote.portable.fixture');
const modules={
 './devnet-generation-custody.mjs':'export function requireDevnetGenerationCustodyResident(r){if(r!==f().resident)throw Error("resident");return f().owner;}',
 './devnet-generation-admission.mjs':`
 export function requireDevnetGenerationAdmission(){return {context:f().context};}
 export function requireDevnetGenerationLaunchPreparationIdentity(value){if(value!==f().prepared)throw Error("preparation");return {generation:f().owner.generation};}
 export async function verifyDevnetGenerationNativeContext(){return {slot:109};}`,
 './devnet-generation-registry.mjs':'export function requireMutableDevnetGenerationContext(){}',
 './devnet-generation-policy.mjs':'export function devnetGenerationDigests(){return f().digests;}export {canonicalGenerationJSON} from '+JSON.stringify(new URL('../../server/devnet-generation-policy.mjs',import.meta.url).href)+';',
 './custody-launch-service-quote.mjs':'export function readCustodyLaunchServicePolicy(){return f().base;}export function readCustodyPolicyFile(){return f().policy;}',
 './postgres-store.mjs':'export function requireOwnedPairedLaunchQuoteRepository(){return f().repository;}'
};
async function simulatedModules(){
 const hooks=registerHooks({resolve(specifier,context,next){
  if(context.parentURL===issuerUrl){
   if(specifier==='./postgres/paired-launch-quotes.mjs')return {url:sqlUrl,shortCircuit:true};
   if(Object.hasOwn(modules,specifier)){
    const src='const f=()=>globalThis[Symbol.for("paired.quote.portable.fixture")];'+modules[specifier];
    return {url:'data:text/javascript,'+encodeURIComponent(src),shortCircuit:true};
   }
  }
  if(context.parentURL===sqlUrl&&specifier==='../custody-paired-launch-quote.mjs')return {url:issuerUrl,shortCircuit:true};
  return next(specifier,context);
 }});
 try{return {...await import(issuerUrl),...await import(sqlUrl)};}finally{hooks.deregister();}
}
async function fixture(t,{smallTable=false,alternateKeys=false}={}){
 const api=await simulatedModules(),wire=await pairedLaunchFixture(),{capture}=wire;
 if(smallTable)setTable(capture,wire.staticAddresses);
 if(alternateKeys){
  // Both alternate destinations are genuinely in the synthetic Pump Global.
  // Prewarm their ATAs so either can form a valid packet independently.
  const {global,quoteMint,quoteTokenProgram}=wire.args;
  global.feeRecipients[0]=point('alternate fee');
  const g=Buffer.from(capture.native.global.dataBase64,'base64');
  PUMP_SDK.offlinePumpProgram.coder.accounts.accountLayouts.get('global').layout.encode(global,g,8);
  capture.native.global.dataBase64=g.toString('base64');
  const extras=[global.feeRecipients[0],global.buybackFeeRecipients[1]].flatMap(key=>
   [key,getAssociatedTokenAddressSync(quoteMint,key,true,quoteTokenProgram)]);
  setTable(capture,[...wire.addresses,...extras,point('alternate treasury')]);
 }
 const {deployment:d,native:n,terms}=capture;
 const {mint,payer,quoteMint,communityAllocation,creatorWalletPercent,holderAirdropPercent}=terms;
 const input={mint,payer,quoteMint,communityAllocation,creatorWalletPercent,holderAirdropPercent,preparationId:'5ab47b27-7e8a-4805-a828-1b6e230e8040'};
 const {generationId,generationIdentityDigest,programId,programDataSha256,authority,genesisHash,metadataOrigin,lookupTable,lookupTableHash,lookupAuthority}=d;
 const {tokenProgram,decimals,feeRecipient,buybackFeeRecipient}=terms;
 const binding={generationId,generationIdentityDigest,programId,programDataSha256,authority,genesisHash,runtimeReleaseDigest:sha('release')};
 const base={servicePolicySha256:sha('base'),recipient:d.serviceRecipient,standardAgency:d.agency,
  serviceFees:{policy:{launchLamports:d.serviceAmountLamports},revision:0},policyHash:d.servicePolicyHash};
 const policy={version:1,kind:'paired-v3-launch',cluster:'devnet',generationId,generationIdentityDigest,programId,programDataSha256,authority,genesisHash,
  metadataOrigin,baseLaunchServicePolicySha256:base.servicePolicySha256,lookupTable,lookupTableHash,lookupAuthority,
  quoteMint,tokenProgram,decimals,feeRecipient,buybackFeeRecipient,pricingMode:'exact-sdk-price-v1',maximumQuoteUnits:'9999999999',maxObservationAgeMs:60000};
 const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED:'true',
  FUNDED_LAUNCH_PAIRED_POLICY_FILE:'/run/paired/policy.json',FUNDED_LAUNCH_PAIRED_POLICY_SHA256:sha('paired'),
  FUNDED_V3_LAUNCH_ENABLED:'true',FUNDED_V3_AGENCY_ENABLED:'true',FUNDED_V3_COLLECTION_ENABLED:'true',FUNDED_V3_SETTLEMENT_ENABLED:'true',
  FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:programDataSha256,DEVNET_METADATA_ORIGIN:metadataOrigin};
 const metadata={name:terms.name,symbol:terms.symbol,mint,creatorWallet:payer};
 const prepared={id:input.preparationId,mint,creator:payer,kind:'protected-v3-launch',metadataStatementHash:await metadataStatementHash(metadata),
  creatorAuthorization:{kind:'wallet-metadata-v1',record:metadata},absence:{slot:108,addresses:[mint]}};
 const g={generationId,genesisHash,deployment:{programId,programDataSha256,authority}};
 const accounts=new Map(Object.values(n).filter(a=>a?.address).map(a=>[a.address,{owner:new PublicKey(a.owner),
  executable:false,data:Buffer.from(a.dataBase64,'base64')}]));
 const f={api,input,prepared,base,policy,accounts,wire,binding,now:Date.now(),reads:0,sql:[],poisoned:false,inserted:0,
  resident:{async assertCurrent(){}},owner:{generation:{assertStoreBindings(){},async inspectLaunchPreparation(){return f.prepared;}},
   store:{async readMetadata(){return metadata;}}},digests:{generationIdentityDigest,runtimeReleaseDigest:binding.runtimeReleaseDigest}};
 f.context={env,policy:{generation:g},connection:{
  async getMultipleAccountsInfoAndContext(keys,config){assert.equal(config.commitment,'finalized');assert(config.minContextSlot>=109);
   f.reads++;f.onRead?.(f);return {context:{slot:110},value:keys.map(k=>accounts.get(String(k))??null)};},
  async getBlockTime(){return Math.floor(f.now/1000);},
  async getLatestBlockhashAndContext(){return {context:{slot:110},value:{blockhash:n.blockhash,lastValidBlockHeight:n.lastValidBlockHeight}};},
  async isBlockhashValid(){return {context:{slot:110},value:true};},async getBlockHeight(){return f.height??n.blockHeight;}
 }};
 const client={release(){},async query(text,params){
  f.sql.push(text);
  const rows=(...values)=>({rows:values,rowCount:values.length});
  if(text.includes('INSERT INTO')){
   const {runtimeReleaseDigest,...stable}=binding;
   assert.equal(params[6],custodyHash({kind:'protected-v3-launch-wallet',binding:stable,mint}));
   assert.match(text,/clock_timestamp/);assert.match(text,/custodyPreparationAliases/);
   assert.match(text,/devnetGenerationLaunchPreparations/);
   if(f.denyInsert)return rows();
   f.row=JSON.parse(params[1]);f.inserted++;
   return rows({entity_key:params[0]});
  }
  if(text.includes('current_setting'))return rows({sync:'on',fsync:'on',full:'on'});
  if(text.includes('generation_registry'))return rows({payload:{binding:{generation:g,generationIdentityDigest},activeRuntimeReleaseDigest:binding.runtimeReleaseDigest}});
  if(text.includes('launchPairedQuotes'))return f.row?rows({payload:structuredClone(f.row)}):rows();
  if(text.includes('clock_timestamp'))return rows({now_ms:String(f.now)});
  if(text.includes('custodyPreparationAliases'))return f.busy?rows({payload:{}}):rows();
  if(text.includes('8249814351'))f.onLock?.(f);
  if(text==='COMMIT'&&f.inserted&&f.lostCommit)throw Error('uncertain SQL ACK');
  if(text==='COMMIT')f.onCommit?.();
  return {command:text,rows:[]};
 }};
 f.repository=api.createPairedLaunchQuoteRepository({pool:{async connect(){return client;}},ensureReady:async()=>{},
  assertOwned(){assert(!f.poisoned);},assertIsolation:async()=>{},onPoison(){f.poisoned=true;}});
 globalThis[mock]=f;
 f.open=()=>api.createCustodyPairedLaunchQuoteProducer({custodyResident:f.resident});
 t.after(async()=>{f.repository.stop();await f.repository.drain();delete globalThis[mock];});
 return f;
}
test('paired launch issuer refuses forged owners, extra readers, copied mutation tickets and unbranded receipts',async t=>{
 const actual=await import('../../server/custody-paired-launch-quote.mjs');
 assert.throws(()=>actual.createCustodyPairedLaunchQuoteProducer({custodyResident:{}}));
 const f=await fixture(t);
 assert.throws(()=>f.api.createCustodyPairedLaunchQuoteProducer({custodyResident:f.resident,pool:{}}));
 const {mint,payer,quoteMint,preparationId}=f.input;
 const scope={mint,payer,quoteMint,preparationId,binding:f.binding,quoteId:null};
 await assert.rejects(f.repository.issue(scope,{}),/transition/);
 await assert.rejects(f.repository.issue(scope,()=>({row:{}})),/transition/);
 assert.throws(()=>f.api.requirePairedLaunchQuoteSnapshot({},f.repository));
 f.context.env.FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED='false';assert.throws(f.open);
 assert.equal(f.sql.length,0);
});
test('paired issuer logic seals one exact SDK cap and embedded service fee then recovers the original before bank reads',async t=>{
 const f=await fixture(t),issuer=f.open(),selection={...f.input},pending=issuer.issue(selection);
 selection.communityAllocation=42;
 const result=await pending;
 assert.equal(result.maximumQuoteUnits,f.wire.capture.terms.quotedQuoteUnits);
 assert.equal(result.maximumQuoteUnits,result.quotedQuoteUnits);assert.equal(result.financialAdmission,false);
 assert.equal(f.row.capture.service.amountLamports,f.base.serviceFees.policy.launchLamports);
 assert.equal(f.row.capture.native.commitment,'finalized');assert.equal(f.row.capture.terms.communityAllocation,3);
 assert.equal(f.row.wire.messageHash,result.messageHash);assert(f.row.wire.packetBytes<=1232);
 assert(f.sql.some(q=>q.includes('8249814351')));assert(f.sql.some(q=>q.includes('81730421')));
 const count=f.reads;assert(count>=2);issuer.stop();await issuer.drain();
 // PostgreSQL jsonb preserves values while reordering object properties.
 const reorder=value=>Array.isArray(value)?value.map(reorder):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reorder(v)])):value;
 f.row=reorder(f.row);
 const restart=f.open();f.accounts.clear();
 assert.deepEqual(await restart.issue(f.input),result);
 const {mint,payer,quoteMint,preparationId}=f.input,identity={mint,payer,quoteMint,preparationId,quoteId:result.quoteId};
 assert.deepEqual(await restart.inspect(identity),result);
 for(const patch of [{payer:String(point('other'))},{quoteMint:String(point('other'))},{communityAllocation:4}])
  await assert.rejects(restart.issue({...f.input,...patch}));
 await assert.rejects(restart.inspect({...identity,quoteId:'launch_paired_1_0123456789abcdef'}));
 f.now+=600001;
 assert.equal((await restart.inspect(identity)).status,'expired');
 await assert.rejects(restart.issue(f.input),/expired/);
 assert.equal(f.reads,count);assert.equal(f.inserted,1);
 f.row.capture.terms.maximumQuoteUnits='1';await assert.rejects(restart.inspect(identity));
});
test('paired issuer logic refuses unsupported price, payment, metadata and changed native evidence without SQL insertion',async t=>{
 const f=await fixture(t),issuer=f.open();
 const {native}=f.wire.capture;
 for(const key of ['global','fees','quoteControl','agency','lookupTable','mint','walletQuote']){
  const address=native[key].address,original=f.accounts.get(address);
  f.accounts.delete(address);await assert.rejects(issuer.issue(f.input));f.accounts.set(address,original);
 }
 f.height=999;await assert.rejects(issuer.issue(f.input));delete f.height;
 f.prepared.creator=String(point('changed'));await assert.rejects(issuer.issue(f.input));f.prepared.creator=f.input.payer;
 f.policy.maximumQuoteUnits='1';await assert.rejects(f.open().issue(f.input),/ceiling|maximum/);f.policy.maximumQuoteUnits='9999999999';
 let observations=0;
 f.onRead=()=>{if(++observations===2)f.accounts.get(native.walletQuote.address).data[64]^=1;};
 await assert.rejects(issuer.issue(f.input),/changed|differs/);assert.equal(f.inserted,0);
});
test('paired issuer refuses an unfit static table before reserving permanent quote identity',async t=>{
 const f=await fixture(t,{smallTable:true});await assert.rejects(f.open().issue(f.input),/packet|1232/);assert.equal(f.inserted,0);
});
test('paired issuer rechecks ownership across awaits and refuses ledger conflict or SQL clock expiry after archive lock',async t=>{
 const f=await fixture(t),issuer=f.open();
 f.onRead=()=>{f.context.env.FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED='false';};
 await assert.rejects(issuer.issue(f.input));delete f.onRead;f.context.env.FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED='true';
 f.denyInsert=true;await assert.rejects(issuer.issue(f.input));assert.equal(f.inserted,0);f.denyInsert=false;
 f.onLock=()=>{f.now+=600001;};
 await assert.rejects(issuer.issue(f.input),/expired|fresh/);assert.equal(f.inserted,0);
});

test('paired quote read rejects a rehashed wire substitution and historical evidence mismatch',async t=>{
 const f=await fixture(t),issuer=f.open(),result=await issuer.issue(f.input);
 const {mint,payer,quoteMint,preparationId}=f.input,identity={mint,payer,quoteMint,preparationId,quoteId:result.quoteId};
 const original=structuredClone(f.row);
 for(const mutate of [row=>row.wire.messageHash=sha('different'),row=>row.wire.unsignedTransactionBase64='AA==',
  row=>row.wire.packetBytes=5,row=>row.capture.native.global.dataBase64='AQ==',row=>row.capture.native.slot++,
  row=>row.capture.service.id='launch_service_1_0123456789abcdef']){
  const {commitmentHash,...content}=structuredClone(original);
  mutate(content);
  f.row={...content,commitmentHash:custodyHash(content)};
  await assert.rejects(issuer.inspect(identity));
 }
});
test('paired SQL conflicts are permanent and an uncertain commit poisons subsequent operations',async t=>{
 const f=await fixture(t),issuer=f.open();
 f.busy=true;await assert.rejects(issuer.issue(f.input),/wallet preparation|retirement/);
 assert.equal(f.reads,0);assert.equal(f.inserted,0);
 f.busy=false;f.lostCommit=true;
 await assert.rejects(issuer.issue(f.input),/uncertain SQL ACK/);
 assert.equal(f.poisoned,true);assert.equal(f.inserted,1);
 await assert.rejects(issuer.issue(f.input));
 assert.equal(f.inserted,1);
});

async function conflict(t,alter){
 const f=await fixture(t),issuer=f.open(),result=await issuer.issue(f.input);
 const {mint,payer,quoteMint,preparationId}=f.input,identity={mint,payer,quoteMint,preparationId,quoteId:result.quoteId};
 const {commitmentHash,...content}=structuredClone(f.row);
 assert.equal(content.wire.serviceFeeLamports,'1000000');
 assert.equal(content.wire.decimals,6);
 await alter(content);
 f.row={...content,commitmentHash:custodyHash(content)};
 const before=f.reads;
 await assert.rejects(issuer.inspect(identity),/retained paired wire|paired reconstruction/i);
 assert.equal(f.poisoned,true);
 await assert.rejects(issuer.inspect(identity),/unavailable|poisoned/i);
 assert.equal(f.reads,before);assert.equal(f.inserted,1);
}
test('paired historical inspection refuses a coherent SDK memo-only wire substituted for a paid capture',async t=>{
 await conflict(t,async row=>{
  const alternate=structuredClone(row.capture);
  alternate.deployment.serviceAmountLamports=alternate.service.amountLamports='0';
  const other=await buildUnsignedPairedLaunch(alternate);
  assert.notEqual(other.messageHash,row.wire.messageHash);
  assert(other.packetBytes<row.wire.packetBytes);
  for(const k of ['unsignedTransactionBase64','messageHash','packetBytes'])row.wire[k]=other[k];
 });
});
test('paired historical inspection refuses a rehashed zero service projection for a paid wire',async t=>{
 await conflict(t,row=>{row.wire.serviceFeeLamports='0';});
});
test('paired historical inspection refuses a rehashed decimal change with the original wire intact',async t=>{
 await conflict(t,row=>{row.wire.decimals=7;});
});
test('paired historical replay verifies an expired genuine zero-service capture without reopening live construction',async t=>{
 const f=await fixture(t);f.base.serviceFees.policy.launchLamports='0';
 const issuer=f.open(),result=await issuer.issue(f.input);
 const {mint,payer,quoteMint,preparationId}=f.input,identity={mint,payer,quoteMint,preparationId,quoteId:result.quoteId};
 assert.equal(result.serviceFeeLamports,'0');
 const before=f.reads;
 f.accounts.clear();f.now+=601000;t.mock.method(Date,'now',()=>f.now);
 await assert.rejects(buildUnsignedPairedLaunch(f.row.capture),/Current service quote/);
 const retained=await issuer.inspect(identity);
 assert.deepEqual(retained,{...result,status:'expired'});
 assert.equal(f.reads,before);assert.equal(f.inserted,1);
});

test('paired historical verification snapshots both inputs, requires the original window and returns no wire or admission',async t=>{
 const f=await fixture(t),issuer=f.open();await issuer.issue(f.input);
 const {capture,wire}=f.row,saved=structuredClone({capture,wire});
 f.now+=601000;t.mock.method(Date,'now',()=>f.now);
 const pending=verifyRetainedPairedLaunchWire(saved);
 saved.capture.service.amountLamports='0';saved.wire.packetBytes=1;
 assert.deepEqual(await pending,{financialAdmission:false,signingAllowed:false,transportAllowed:false,sourceAdmission:false});
 await assert.rejects(buildUnsignedPairedLaunch(capture,true),/Current service quote/);
 await assert.rejects(verifyRetainedPairedLaunchWire({capture,wire,now:Date.parse(capture.service.createdAt)}));
 let getter=false;
 await assert.rejects(verifyRetainedPairedLaunchWire({capture,get wire(){getter=true;return wire;}}),/descriptor/);
 assert.equal(getter,false);
 for(const mutate of [c=>c.service.createdAt=new Date(Date.parse(c.service.createdAt)+1).toISOString(),
  c=>c.service.expiresAt=new Date(Date.parse(c.service.expiresAt)+1).toISOString(),
  c=>c.service.id='launch_service_1_0123456789abcdef',
  c=>{c.service.recipient=c.deployment.serviceRecipient=c.terms.payer;}]){
  const changed=structuredClone(capture);mutate(changed);
  await assert.rejects(verifyRetainedPairedLaunchWire({capture:changed,wire:{...wire,captureHash:custodyHash(changed)}}));
 }
});

async function policyConflict(t,change){
 const f=await fixture(t,{alternateKeys:true}),issuer=f.open(),result=await issuer.issue(f.input);
 const {mint,payer,quoteMint,preparationId}=f.input,identity={mint,payer,quoteMint,preparationId,quoteId:result.quoteId};
 const {commitmentHash,...alternate}=structuredClone(f.row);
 change(alternate.capture,f);
 alternate.capture=JSON.parse(canonicalGenerationJSON(alternate.capture));
 alternate.wire=await buildUnsignedPairedLaunch(alternate.capture);
 assert.notEqual(alternate.wire.captureHash,f.row.wire.captureHash);
 await verifyRetainedPairedLaunchWire({capture:alternate.capture,wire:alternate.wire});
 f.row={...alternate,commitmentHash:custodyHash(alternate)};
 const before=f.reads,sqlBefore=f.sql.length;
 await assert.rejects(issuer.inspect(identity),/paired policy pin|paired operator policy/i);
 assert(!f.sql.slice(sqlBefore).includes('COMMIT'),'A conflicting capture must fail inside the read, before COMMIT.');
 assert.equal(f.reads,before);assert.equal(f.inserted,1);
}
test('paired quote rejects a coherent seven-decimal capture and wire under a six-decimal operator pin',async t=>{
 await policyConflict(t,c=>{
  const data=Buffer.from(c.native.mint.dataBase64,'base64');
  data[44]=7;c.native.mint.dataBase64=data.toString('base64');c.terms.decimals=7;
 });
});
test('paired quote rejects a coherent alternate Global-listed fee recipient and its canonical ATA',async t=>{
 await policyConflict(t,(c,f)=>{c.terms.feeRecipient=String(f.wire.args.global.feeRecipients[0]);});
});
test('paired quote rejects a coherent alternate Global-listed buyback recipient and its canonical ATA',async t=>{
 await policyConflict(t,(c,f)=>{c.terms.buybackFeeRecipient=String(f.wire.args.global.buybackFeeRecipients[1]);});
});
test('paired quote enforces the pinned metadata origin, table identity, bytes and authority before a repository receipt',async t=>{
 for(const change of [
  c=>{c.deployment.metadataOrigin='https://other.dev';},
  c=>{c.deployment.lookupTable=c.native.lookupTable.address=String(point('alternate table'));},
  c=>{const data=Buffer.from(c.native.lookupTable.dataBase64,'base64');
   data.writeBigUInt64LE(99n,12);c.native.lookupTable.dataBase64=data.toString('base64');c.deployment.lookupTableHash=sha(data);},
  c=>{const data=Buffer.from(c.native.lookupTable.dataBase64,'base64'),other=point('alternate table authority');
   other.toBuffer().copy(data,22);c.native.lookupTable.dataBase64=data.toString('base64');c.deployment.lookupTableHash=sha(data);
   c.deployment.lookupAuthority=String(other);}
 ])await policyConflict(t,change);
});
test('paired quote rejects coherent fee amount, treasury or service hash changes before issuing a repository receipt',async t=>{
 for(const change of [
  c=>{c.deployment.serviceAmountLamports=c.service.amountLamports='0';},
  c=>{c.deployment.serviceRecipient=c.service.recipient=String(point('alternate treasury'));},
  c=>{c.deployment.servicePolicyHash=c.service.policyHash=sha('changed service');}
 ])await policyConflict(t,change);
});

test('paired quote repository refuses a copied plain selector before SQL and checks the current pinned service before receipt',async t=>{
 const f=await fixture(t),issuer=f.open();
 const {mint,payer,quoteMint,preparationId}=f.input;
 const fake={mint,payer,quoteMint,preparationId,binding:structuredClone(f.binding),quoteId:null};
 await assert.rejects(f.repository.read(Object.freeze(fake)),/scope|selector/);assert.equal(f.sql.length,0);
 const issued=await issuer.issue(f.input);
 const count=f.sql.length;
 await assert.rejects(f.repository.read({...fake,quoteId:issued.quoteId}),/scope|selector/);assert.equal(f.sql.length,count);
 f.onCommit=()=>{f.base.serviceFees.policy.launchLamports='0';};
 await assert.rejects(issuer.inspect({mint,payer,quoteMint,preparationId,quoteId:issued.quoteId}),/policy changed/);
 assert.equal(f.poisoned,true);assert.equal(f.inserted,1);
});
