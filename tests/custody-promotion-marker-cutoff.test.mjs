import test from 'node:test';
import assert from 'node:assert/strict';
import {markerFixture} from './helpers/custody-promotion-marker-cutoff.mjs';

// The portable adapter returns the DB decision at INSERT. PostgreSQL itself
// evaluates the expiry predicate in the separate native payer-lock regression.
function fixture({standard=false}={}){
 const state={now:1000,events:[],matched:1,rows:new Map()};
 const client={release(){},async query(sql,params=[]){
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)){state.events.push(sql);return{command:sql};}
  if(sql.includes("current_setting('synchronous_commit')"))return{rows:[{sync:'on',fsync:'on',full:'on'}]};
  if(sql.startsWith('SELECT floor(extract(epoch'))return{rows:[{now_ms:String(state.now)}]};
  if(sql.startsWith('SELECT pg_advisory_xact_lock(hashtextextended')){state.events.push('payer');return{rows:[]};}
  if(sql.startsWith('SELECT payload FROM funded_private.generation_registry')){state.events.push('generation');return{rows:[]};}
  if(sql.startsWith('SELECT payload FROM funded_private.sealed_entities')){
   const payload=state.rows.get(params[0]);return{rows:payload?[{payload:structuredClone(payload)}]:[]};
  }
  if(sql.startsWith('INSERT INTO funded_private.sealed_entities')){
   const conditional=/\bSELECT\b/i.test(sql);
   state.events.push(conditional?'conditional':'plain');
   const rowCount=conditional?state.matched:1;
   if(rowCount===1)state.rows.set(f.marker.preparationId,structuredClone(f.marker));
   return{rowCount,rows:[]};
  }
  assert(sql.startsWith('SELECT '),'Unexpected storage operation');return{rows:[]};
 }};
 const f=markerFixture({connect:async()=>client},2000,{standard});
 if(!standard)state.rows.set(f.consent.preparationId,f.consent);
 return{...f,...state,state};
}

test('promotion marker requires exactly one post-lock insert before committing the first hold',async()=>{
 for(const matched of [0,2,null]){
  const f=fixture();f.state.matched=matched;
  await assert.rejects(f.submit(),/promotion/i);
  assert.deepEqual(f.times,[1000]);assert(!f.rows.has(f.marker.preparationId));
  assert.deepEqual(f.events,['BEGIN','payer','generation','conditional','ROLLBACK']);
 }
});
test('promotion marker cannot borrow a missing, malformed or differently bound sealed consent',async()=>{
 for(const mutate of [
  f=>f.rows.clear(),f=>f.consent.version++,f=>f.consent.kind='other',f=>f.consent.preparationId='a'.repeat(64),
  f=>f.consent.walletPreparationId='b'.repeat(64),f=>f.consent.binding={...f.consent.binding,authority:'other'},
  f=>f.consent.mint='other',f=>f.consent.messageHash='c'.repeat(64),f=>f.consent.wireHash='d'.repeat(64),
  f=>f.consent.signature='other',f=>f.consent.reviewFacts.reviewExpiresAt++,f=>f.consent.reviewExpiresAt='2000',
  f=>f.consent.reviewExpiresAt=f.consent.reviewFacts.reviewExpiresAt=Number.MAX_SAFE_INTEGER+1,
  f=>{f.marker.consentId='e'.repeat(64);f.consent.preparationId=f.marker.consentId;f.rows.set(f.marker.consentId,f.consent);},
  f=>f.marker.preparationId='f'.repeat(64)
 ]){
  const f=fixture();mutate(f);await assert.rejects(f.submit(),/promotion/i);
  assert.equal(f.events.at(-1),'ROLLBACK');assert(!f.rows.has(f.marker.preparationId));
 }
});
test('promotion marker recovery does not consume another hold or apply a new approval window',async()=>{
 const f=fixture();await f.submit();assert.deepEqual(f.events,['BEGIN','payer','generation','conditional','COMMIT']);
 f.events.length=0;f.state.now=3000;f.state.matched=0;
 await f.submit();assert.deepEqual(f.events,['BEGIN','COMMIT']);assert.equal(f.rows.size,2);
});
test('Standard launch keeps its original insert and requires no promotion consent',async()=>{
 const f=fixture({standard:true});await f.submit();assert.equal(f.rows.size,1);
 assert.deepEqual(f.events,['BEGIN','payer','generation','plain','COMMIT']);
});
