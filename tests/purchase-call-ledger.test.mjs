import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerRepository,migrate} from '../server/postgres/ledger.mjs';

function database(legacy=null){
  const rows=new Map();let locked=false;
  const client={release(){},async query(sql,args){
    if(sql.startsWith('SELECT pg_advisory_xact_lock'))locked=true;
    if(sql==='SELECT id FROM state_meta WHERE id = 1')return{rows:[],rowCount:0};
    if(sql==='SELECT payload FROM app_state WHERE id = 1')return{rows:[{payload:legacy}],rowCount:1};
    if(sql.startsWith('SELECT version FROM read_model_versions'))return{rows:[{version:3}],rowCount:1};
    if(sql.startsWith('SELECT version, last_indexed_at'))return{rows:[{version:4}],rowCount:1};
    if(sql==='SELECT bucket, entity_key, payload FROM public.state_entities')return{rows:[...rows.values()],rowCount:rows.size};
    if(sql.startsWith('INSERT INTO state_entities')||sql.startsWith('INSERT INTO public.state_entities')){
      assert(locked,'Entity writes retain the existing advisory transaction lock.');
      rows.set(args[0]+':'+args[1],{bucket:args[0],entity_key:args[1],payload:JSON.parse(args[2])});
    }
    return{rows:[],rowCount:0};
  }};
  const pool={connect:async()=>client};
  return{pool,repo:()=>createLedgerRepository({pool,ensureReady:async()=>{}})};
}

test('fresh PostgreSQL ledger initializes purchase calls and preserves financial originals across updates',async()=>{
  const db=database(),original={status:'verification-pending',signedTransaction:'unchanged-original'};
  assert.deepEqual((await db.repo().read()).purchaseCalls,{});
  await db.repo().update(state=>{state.purchaseCalls.purchase={signature:'receipt',amountLamports:'1'};state.v3CreatorRewardFunding.source=original;});
  await db.repo().update(state=>{state.adminSettings.example={enabled:false};});
  const restored=await db.repo().read();
  assert.deepEqual(restored.purchaseCalls.purchase,{signature:'receipt',amountLamports:'1'});
  assert.deepEqual(restored.v3CreatorRewardFunding.source,original);
});

test('legacy PostgreSQL migration normalizes missing or null purchase calls without losing retained originals',async()=>{
  const original={state:'wallet-approved',walletSignedTransaction:'retained-wallet-original'};
  for(const legacy of [{v3CreatorRewardFunding:{source:original}},{purchaseCalls:null,v3CreatorRewardFunding:{source:original}}]){
    const bytes=JSON.stringify(legacy),db=database(legacy);
    await migrate(db.pool);
    const restored=await db.repo().read();
    assert.deepEqual(restored.purchaseCalls,{});
    assert.deepEqual(restored.v3CreatorRewardFunding.source,original);
    assert.equal(JSON.stringify(legacy),bytes);
  }
});
