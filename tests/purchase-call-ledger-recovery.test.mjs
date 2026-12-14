import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerRepository,migrate} from '../server/postgres/ledger.mjs';

const mint='So11111111111111111111111111111111111111112';
const purchase={id:'devnet:wallet:mint:verified-buy-signature',mint};
const clone=value=>JSON.parse(JSON.stringify(value));

function database({entities=[],legacy={}}={}){
 const rows=new Map(entities.map(row=>[`${row.bucket}:${row.entity_key}`,clone(row)]));
 let active=false,readOnly=false,locked=false,initialized=false;
 const client={release(){},async query(sql,params=[]){
  if(sql.startsWith('BEGIN')){assert.equal(active,false);active=true;readOnly=sql.includes('READ ONLY');locked=false;}
  if(sql==='COMMIT'||sql==='ROLLBACK'){assert.equal(active,true);active=false;locked=false;}
  if(sql.startsWith('SELECT pg_advisory_xact_lock')){assert(active&&!readOnly);locked=true;}
  if(sql==='SELECT id FROM state_meta WHERE id = 1')return{rows:initialized?[{id:1}]:[],rowCount:initialized?1:0};
  if(sql==='SELECT payload FROM app_state WHERE id = 1')return{rows:[{payload:clone(legacy)}],rowCount:1};
  if(sql==='SELECT version, last_indexed_at FROM state_meta WHERE id = 1')return{rows:[{version:4,last_indexed_at:null}],rowCount:1};
  if(sql==='SELECT bucket, entity_key, payload FROM public.state_entities')return{rows:clone([...rows.values()]),rowCount:rows.size};
  if(sql.startsWith('SELECT version FROM read_model_versions'))return{rows:[{version:3}],rowCount:1};
  if(sql.startsWith('INSERT INTO state_entities')||sql.startsWith('INSERT INTO public.state_entities')){
   assert(active&&!readOnly&&locked,'Entity writes retain the existing transaction and advisory lock.');
   rows.set(`${params[0]}:${params[1]}`,{bucket:params[0],entity_key:params[1],payload:JSON.parse(params[2])});
  }
  if(sql.startsWith('DELETE FROM public.state_entities')){assert(active&&!readOnly&&locked);rows.delete(`${params[0]}:${params[1]}`);}
  if(sql.startsWith('INSERT INTO state_meta')){assert(active&&!readOnly&&locked);initialized=true;}
  return{rows:[],rowCount:0};
 }};
 const pool={connect:async()=>client};
 return{pool,rows,repository:()=>createLedgerRepository({pool,ensureReady:async()=>{}})};
}

test('PostgreSQL whole-ledger reload preserves purchase call attribution during unrelated journal updates',async()=>{
 const funding={status:'verification-pending',signature:'retained-original',signedTransaction:'retained-wire',amount:'200000'};
 const db=database({entities:[{bucket:'purchaseCalls',entity_key:purchase.id,payload:purchase},
  {bucket:'v3CreatorRewardFunding',entity_key:'source',payload:funding}]});
 const loaded=await db.repository().read();assert.deepEqual(loaded.purchaseCalls,{[purchase.id]:purchase});
 await db.repository().update(state=>{assert.deepEqual(state.purchaseCalls[purchase.id],purchase);state.appTradeReferralScans.quote={status:'indexing',before:'checkpoint'};});
 const restored=await db.repository().read();assert.deepEqual(restored.purchaseCalls,{[purchase.id]:purchase});
 assert.deepEqual(restored.v3CreatorRewardFunding.source,funding);assert.deepEqual(restored.appTradeReferralScans.quote,{status:'indexing',before:'checkpoint'});
 const another={id:'devnet:wallet:mint:another-verified-buy',mint};
 await db.repository().update(state=>{state.purchaseCalls[another.id]=another;});
 assert.deepEqual((await db.repository().read()).purchaseCalls,{[purchase.id]:purchase,[another.id]:another});
 assert.deepEqual(db.rows.get(`purchaseCalls:${purchase.id}`).payload,purchase);
});

test('PostgreSQL migration normalizes absent and null purchase call buckets while preserving legacy purchase attribution',async()=>{
 for(const legacy of [{},{purchaseCalls:null},{purchaseCalls:{[purchase.id]:purchase}}]){
  const db=database({legacy});await migrate(db.pool);
  const expected=legacy.purchaseCalls||{};
  assert.deepEqual((await db.repository().read()).purchaseCalls,expected);
  await db.repository().update(state=>{state.appTradeReferralScans.check={status:'indexed'};});
  const restored=await db.repository().read();assert.deepEqual(restored.purchaseCalls,expected);assert.equal(restored.appTradeReferralScans.check.status,'indexed');
 }
});
