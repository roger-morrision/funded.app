import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const module=await import('../server/custody-restore-witness.mjs').catch(error=>{
 if(error.code==='ERR_MODULE_NOT_FOUND')return null;throw error;
});
const api=()=>{assert.ok(module,'Selected custody PostgreSQL/FILE restore witness is required.');return module;};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const bytes=value=>Buffer.from(JSON.stringify(value));
const context={generationId:'qa-restore',generationIdentityDigest:'1'.repeat(64),runtimeReleaseDigest:'2'.repeat(64),
 genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',databaseName:'funded_restore_qa',
 databaseServerIdentitySha256:'3'.repeat(64),ownerRole:'restore_owner',appRole:'restore_app',custodyWriterRole:'restore_writer'};
function fixture({empty=false}={}){
 const relations=Object.fromEntries(api().CUSTODY_RESTORE_RELATIONS.map(name=>[name,bytes([])]));
 relations['funded_private.custody_reservations']=bytes(empty?[]:[{reservation_id:'saved-original',payload:{
  original:{transactionBase64:'exact-retained-synthetic-wire',signature:'exact-retained-synthetic-signature'},
  maximumAuthorityDebitLamports:'6073',signing:{consumed:true},transport:{status:'uncertain'}}}]);
 const rewardFile=bytes({version:2,schedules:{},dailyBonusSnapshots:{}});
 const manifest={schemaVersion:1,kind:'custody-pending-original-copy-v1',reviewedContext:context,
  relations:Object.fromEntries(Object.entries(relations).map(([name,value])=>[name,{sha256:hash(value),rows:JSON.parse(value).length}])),
  rewardFileSha256:hash(rewardFile)};
 const manifestBytes=bytes(manifest);
 return {manifest,manifestBytes,expectedManifestSha256:hash(manifestBytes),expectedContext:context,relations,rewardFile};
}
const verify=f=>api().verifyCustodyRestoreWitness(f);

test('externally pinned custody restore witness verifies every copied relation and FILE without granting financial authority',()=>{
 const f=fixture(),before=Object.fromEntries(Object.entries(f.relations).map(([k,v])=>[k,Buffer.from(v)]));
 const result=verify(f);
 assert.equal(result.pendingOriginals,1);assert.equal(result.relations,33);
 for(const name of ['financialAdmission','signingAllowed','transportAllowed','activationAuthorized','liabilityClearance'])assert.equal(result[name],false);
 assert.equal(result.witnessSha256,f.expectedManifestSha256);
 for(const [name,value]of Object.entries(before))assert.deepEqual(f.relations[name],value);
 assert.equal(Object.hasOwn(result,'transactionBase64'),false);
});

test('custody restore fixed inventory covers complete committed PG tables and sanitized financial projections',async()=>{
 const tables=[];
 for(const [file,schema]of [['db/schema.sql','public'],['db/discovery.sql','public'],['db/devnet-isolation.sql','funded_private']]){
  const source=await readFile(new URL('../'+file,import.meta.url),'utf8');
  for(const match of source.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(?:funded_private\.)?([a-z_]+)/gm))tables.push(schema+'.'+match[1]);
 }
 assert.deepEqual([...api().CUSTODY_RESTORE_TABLES].sort(),tables.sort());
 assert.deepEqual([...api().CUSTODY_RESTORE_VIEWS].sort(),['funded_private.app_sealed_state','funded_private.custody_history','funded_private.generation_history']);
});

test('custody restore refuses missing or extra relations and partial FILE copies even with intact siblings',()=>{
 for(const name of api().CUSTODY_RESTORE_RELATIONS){const f=fixture();delete f.relations[name];assert.throws(()=>verify(f),/complete.*relation|relation.*inventory/i);}
 const extra=fixture();extra.relations['public.unreviewed_financial_writer']=bytes([]);assert.throws(()=>verify(extra),/relation.*inventory/i);
 const changed=fixture();changed.relations['funded_private.custody_reservation_aliases']=bytes([{alias_key:'replacement'}]);assert.throws(()=>verify(changed),/restored.*relation|relation.*witness/i);
 const file=fixture();file.rewardFile=bytes({version:2,schedules:{replacement:{}}});assert.throws(()=>verify(file),/FILE.*witness/i);
});

test('custody restore refuses coherent old bundles, absent external digest and wrong current context',()=>{
 const latest=fixture(),old=fixture({empty:true});old.expectedManifestSha256=latest.expectedManifestSha256;
 assert.throws(()=>verify(old),/retained digest|witness bytes/i);
 const missing=fixture();delete missing.expectedManifestSha256;assert.throws(()=>verify(missing),/externally retained/i);
 for(const key of Object.keys(context)){const f=fixture();f.expectedContext={...context,[key]:'different'};assert.throws(()=>verify(f),/context/i);}
});

test('custody pending-original rehearsal rejects freshly witnessed empty stores and malformed counts without liability clearance',()=>{
 assert.throws(()=>verify(fixture({empty:true})),/pending original|empty.*clearance/i);
 for(const mutate of [f=>{f.manifest.relations['funded_private.custody_reservations'].rows=0;},
  f=>{delete f.manifest.relations['funded_private.custody_history'];},f=>{f.manifest.relations['public.unreviewed']={rows:0,sha256:hash(bytes([]))};}]){
  const f=fixture();mutate(f);f.manifestBytes=bytes(f.manifest);f.expectedManifestSha256=hash(f.manifestBytes);
  assert.throws(()=>verify(f),/count|relation.*inventory/i);
 }
});
