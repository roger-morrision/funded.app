import test from 'node:test';
import assert from 'node:assert/strict';
import * as factory from '../server/postgres-store.mjs';
import {createLedgerRepository} from '../server/postgres/ledger.mjs';

for(const [name,title]of [
 ['requireOwnedLaunchPromotionQuoteRepository','private promotion quote repositories refuse copied writer labels before caller getters'],
 ['requireOwnedAgencyDeliveryOutboxRepository','agency outbox repositories refuse copied writer labels before caller getters'],
])test(title,()=>{
  assert.equal(typeof factory[name],'function','The fixed factory-owned repository boundary is required');
  let reads=0;const copied=Object.create(null);
  for(const field of ['databaseUrl','pool','identity','isolation','launchPromotionQuotes','agencyDeliveryOutbox']){
    Object.defineProperty(copied,field,{enumerable:true,get(){reads++;throw Error('Caller credentials must not be read');}});
  }
  assert.throws(()=>factory[name](copied),/owned|PostgreSQL|repository|required/i);
  assert.throws(()=>factory[name]({isolation:{component:'custody',purpose:'primary'},isolationReady:true}),/owned|PostgreSQL|repository|required/i);
  assert.equal(reads,0);
});

test('generic custody ledger updates cannot manufacture private promotion quotes',async()=>{
  const statements=[];
  const client={async query(sql){statements.push(sql);return{rows:sql.startsWith('SELECT version,')?[{version:4}]:[]};},release(){}};
  const repository=createLedgerRepository({pool:{connect:async()=>client},ensureReady:async()=>{},isolation:{component:'custody'}});
  await assert.rejects(repository.update(state=>{
    state.launchPromotionQuotes??={};
    state.launchPromotionQuotes.forged={quote:{id:'caller-quote'},pricingEvidence:{price:'caller-price'}};
  }),/fixed private producer/);
  assert(statements.includes('ROLLBACK'));
  assert(!statements.includes('COMMIT'));
  assert(!statements.some(sql=>sql.startsWith('INSERT')));
});

test('app ledger snapshots omit private promotion quote collections',async()=>{
  const client={async query(sql){return{rows:sql.startsWith('SELECT version,')?[{version:4}]:[]};},release(){}};
  const repository=createLedgerRepository({pool:{connect:async()=>client},ensureReady:async()=>{},isolation:{component:'app'}});
  assert.equal(Object.hasOwn(await repository.read(),'launchPromotionQuotes'),false);
});

test('an awaited ordinary ledger write cannot add a private promotion quote after validation',async()=>{
  let captured;const writes=[];
  const client={async query(sql,args){
    if(sql.startsWith('INSERT')){
      writes.push({sql,args});
      if(args?.[0]==='listingQuotes')captured.launchPromotionQuotes.forged={quote:{id:'late-caller-quote'}};
    }
    return{rows:sql.startsWith('SELECT version,')?[{version:4}]:[]};
  },release(){}};
  const repository=createLedgerRepository({pool:{connect:async()=>client},ensureReady:async()=>{},isolation:{component:'custody'}});
  await repository.update(state=>{captured=state;state.listingQuotes.ordinary={id:'ordinary'};});
  assert(writes.some(({args})=>args?.[0]==='listingQuotes'));
  assert(!writes.some(({sql,args})=>sql.includes('sealed_entities')&&args?.[0]==='launchPromotionQuotes'));
});
