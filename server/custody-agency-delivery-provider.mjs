// Actual readonly provider evidence only. Nothing here admits a source, signs,
// publishes, debits, migrates a table or constructs native payment permission.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import * as postgres from './postgres-store.mjs';
import {requireAgencyDeliveryOutboxSnapshot} from './postgres/agency-delivery-outbox.mjs';
import {requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {allocationAuditHash as hash} from './allocation-audit-hash.mjs';
import {readAgencyDeliveryConfiguration,readAgencyDeliveryCredential} from './custody-agency-delivery-config.mjs';
import {readAgencyProviderJSON} from './custody-agency-delivery-http.mjs';
import {requireExactAgencyPromotionDelivery} from './agency-promotion-delivery.mjs';

const receipts=new WeakMap();
function actual(context){
  const owned=requireDevnetGenerationAdmission(context?.generation),identity=requirePostgresStoreIdentity(context.store);
  context.generation.assertStoreBindings({store:context.store});
  assert(identity===requirePostgresStoreIdentity(owned.store)&&context.connection===owned.context.connection,'Actual private provider owner/store/connection required.');
  const bootstrap=owned.context.custodyBootstrap,saved=requireDevnetGenerationCustodyBootstrap(bootstrap);
  assertDevnetGenerationCustodyBootstrapCurrent(bootstrap,{policy:owned.policy,env:owned.context.env});
  assert(saved.policy===owned.policy&&saved.env===owned.context.env&&saved.connection===context.connection,'Actual primary provider bootstrap required.');
  return{owned,identity,env:owned.context.env};
}
function configFor(context){
  const owner=actual(context),config=readAgencyDeliveryConfiguration(owner.env),g=owner.owned.policy.generation;
  assert(config.generationId===g.generationId&&config.genesisHash===g.genesisHash&&config.programId===g.deployment.programId&&config.programDataSha256===g.deployment.programDataSha256,'Provider pinned generation/deployment differs.');
  assert(typeof postgres.requireOwnedAgencyDeliveryOutboxRepository==='function','Actual owned agency outbox wiring required.');
  const outbox=postgres.requireOwnedAgencyDeliveryOutboxRepository(context.store);return{...owner,config,outbox};
}
function savedIntent(state,eventId,config){
  const row=state.v3AgencyPromotions?.[eventId];
  const agency=state.launches?.[row?.mint]?.marketingAgency;
  assert(row&&row.key===eventId&&eventId===`agency:${row.mint}:0:${row.sequence}`&&Number.isSafeInteger(row.sequence)&&row.sequence>=0
    &&row.sequence<=0xffffffff&&typeof row.amount==='string'&&/^[1-9]\d*$/.test(row.amount)&&BigInt(row.amount)<=0xffffffffffffffffn
    &&typeof row.recipient==='string'&&String(new PublicKey(row.recipient))===row.recipient
    &&agency?.version===MARKETING_AGENCY_POLICY.version&&agency.selectedAgents?.includes('x-promotion')
    &&row.programId===config.programId&&row.approvedHash===config.programDataSha256&&['queued','finalized'].includes(row.status)
    &&row.event?.id===eventId&&row.event.kind==='agency_promotion'&&row.event.cluster==='devnet'&&hash(row.event)===row.eventHash
    &&row.event.text.includes(`${config.publicOrigin}/token/${row.mint}`),'Exact protected durable promotion intent required.');return structuredClone(row);
}
function savedOutbox(row,intent){
  assert(row?.status==='posted'&&hash(row.event)===intent.eventHash&&typeof row.result?.id==='string'&&/^[1-9]\d{0,19}$/.test(row.result.id)
    &&BigInt(row.result.id)<=0xffffffffffffffffn&&row.result.url===`https://x.com/i/web/status/${row.result.id}`,'Exact durable posted provider original required.');return row.result.id;
}
function expandedText(post){
  assert(typeof post?.text==='string');const rows=post.entities?.urls||[];assert(Array.isArray(rows)&&rows.length<=16);const urls=new Map();
  for(const row of rows){assert(/^https:\/\/t\.co\/[A-Za-z0-9]+$/.test(row.url||'')&&typeof row.expanded_url==='string');const url=new URL(row.expanded_url);assert(url.protocol==='https:'&&!url.username&&!url.password&&!urls.has(row.url));urls.set(row.url,row.expanded_url);}
  return post.text.replace(/https:\/\/t\.co\/[A-Za-z0-9]+/g,url=>{assert(urls.has(url),'Provider URL expansion missing.');return urls.get(url);});
}

export function requireCustodyAgencyDelivery(value,{context,eventId,eventHash,postId}={}){
  const saved=receipts.get(value);assert(saved,'Actual private authenticated provider delivery required.');
  const current=configFor(context);assert(current.identity===saved.identity&&context.generation===saved.generation&&context.connection===saved.connection
    &&current.outbox===saved.outbox&&hash(current.config)===saved.configHash&&Date.now()>=saved.observedAt&&Date.now()-saved.observedAt<=60000,'Provider receipt owner/configuration or freshness differs.');
  requireAgencyDeliveryOutboxSnapshot(saved.outboxReceipt,current.outbox);
  for(const [name,pin] of Object.entries({eventId,eventHash,postId}))if(pin!==undefined)assert.equal(saved.data[name],pin,'Provider delivery original differs.');
  return structuredClone(saved.data);
}

export async function loadCustodyAgencyDelivery(options={}){
  assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact provider input required.');const fields=Object.getOwnPropertyDescriptors(options);
  assert(Reflect.ownKeys(fields).every(name=>['context','eventId'].includes(name)&&fields[name].enumerable&&Object.hasOwn(fields[name],'value')),'Provider accepts no caller loaders, credentials, URLs or observations.');
  const {context,eventId}=options,{owned,identity,config,outbox}=configFor(context);assert(typeof eventId==='string'&&eventId.length<=240);
  await context.generation.assertReleaseCurrent();assert.equal(await context.connection.getGenesisHash(),config.genesisHash);
  const intent=savedIntent(await context.store.read(),eventId,config),source=await context.generation.inspectSource({source:{kind:'protected-v3-launch',mint:intent.mint}});
  assert(requireDevnetGenerationSourceIdentity(source).generation===context.generation,'Actual protected provider source identity required.');
  // Reuse the already initialized, identity-checked owner pool. The narrow
  // repository performs a fixed schema-qualified SELECT, never DDL or writes;
  // absent table/read privilege refuses without opening a substitute pool.
  const readOutbox=async()=>{
    assert.equal(postgres.requireOwnedAgencyDeliveryOutboxRepository(context.store),outbox,'Provider outbox owner changed.');
    const read=await outbox.read({eventId,accountId:config.outboxAccount});
    const snapshot=requireAgencyDeliveryOutboxSnapshot(read.receipt,outbox);
    assert.equal(postgres.requireOwnedAgencyDeliveryOutboxRepository(context.store),outbox,'Provider outbox owner changed.');
    return {...snapshot,receipt:read.receipt};
  };
  try{
    const before=await readOutbox(),original=savedOutbox(before.row,intent),token=readAgencyDeliveryCredential(config);
    const account=(await readAgencyProviderJSON({token,resource:'account'}))?.data;
    assert(account?.id===config.accountId&&typeof account.username==='string'&&account.username.toLowerCase()===config.handle.toLowerCase(),'Authenticated provider account differs.');
    const post=(await readAgencyProviderJSON({token,resource:original}))?.data;
    assert(post?.id===original&&post.author_id===config.accountId,'Provider post identity or author differs.');
    const observedAt=Date.now(),delivery={id:post.id,authorId:post.author_id,text:expandedText(post),createdAt:post.created_at,verified:true};
    const deliveryHash=requireExactAgencyPromotionDelivery(delivery,{postId:original,text:intent.event.text,createdAt:intent.createdAt,now:observedAt}).toString('hex');
    assert.equal(hash(savedIntent(await context.store.read(),eventId,config)),hash(intent),'Provider intent changed during observation.');
    const after=await readOutbox();assert.equal(savedOutbox(after.row,intent),original,'Provider outbox original changed during observation.');
    assert(after.databaseNow>=before.databaseNow,'Provider outbox SQL clock regressed.');
    assert.equal(hash(configFor(context).config),hash(config));assert.equal(readAgencyDeliveryCredential(config),token,'Provider credential rotated during observation.');
    assert.equal(await context.connection.getGenesisHash(),config.genesisHash);await context.generation.assertReleaseCurrent();actual(context);
    const cap=Object.freeze({}),data={version:1,eventId,eventHash:intent.eventHash,postId:original,deliveryHash,delivery,
      sourceHash:requireDevnetGenerationSourceIdentity(source).sourceHash,generationId:owned.policy.generation.generationId,
      observedAt,financialAdmission:false,signingAllowed:false,transportAllowed:false};
    receipts.set(cap,{identity,generation:context.generation,connection:context.connection,outbox,outboxReceipt:after.receipt,configHash:hash(config),observedAt,data});return cap;
  }catch{throw Object.assign(new Error('Actual authenticated agency delivery is unavailable; billing remains refused.'),{status:503,code:'AGENCY_DELIVERY_UNAVAILABLE'});}
}
