import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {PublicKey} from '@solana/web3.js';
import * as factory from '../server/postgres-store.mjs';
import {createLedgerRepository} from '../server/postgres/ledger.mjs';
import {DEVNET_PROTECTED_BUCKETS,DEVNET_SEALED_BUCKETS} from '../server/postgres/isolation.mjs';
import {pairedLaunchQuoteEntityKey} from '../server/postgres/paired-launch-quotes.mjs';
import {custodyHash} from '../server/custody-native-costs.mjs';

const bucket='launchPairedQuotes',noop=()=>{};
test('paired launch quote repository refuses copied owners without reading caller pool or credential getters',()=>{
 const requireRepository=factory.requireOwnedPairedLaunchQuoteRepository;
 assert.equal(typeof requireRepository,'function');
 const copied=Object.create(null);let reads=0;
 for(const name of ['pool','identity','databaseUrl','isolation','launchPairedQuotes']){
  Object.defineProperty(copied,name,{enumerable:true,get(){reads++;throw Error('unexpected getter');}});
 }
 assert.throws(()=>requireRepository(copied),/owned|repository/i);
 assert.throws(()=>requireRepository({isolation:{component:'custody'},isolationReady:true,launchPairedQuotes:{}}),/owned|repository/i);
 assert.equal(reads,0);
});
test('paired launch quote SQL contract seals the private bucket, forbids public shadows and omits it from the app view',async()=>{
 const sql=await readFile(new URL('../db/devnet-isolation.sql',import.meta.url),'utf8');
 const names=list=>list.map(k=>"'"+k+"'").join(',');
 assert.equal(DEVNET_SEALED_BUCKETS.filter(k=>k===bucket).length,1);
 assert.equal(DEVNET_PROTECTED_BUCKETS.filter(k=>k===bucket).length,1);
 assert(sql.includes('CONSTRAINT sealed_entity_kind CHECK(bucket=ANY(ARRAY['+names(DEVNET_SEALED_BUCKETS)+']))'));
 assert(sql.includes('CONSTRAINT funded_private_no_shadow CHECK(bucket<>ALL(ARRAY['+names(DEVNET_PROTECTED_BUCKETS)+']))'));
 const view=sql.split('CREATE VIEW funded_private.app_sealed_state')[1].split(';')[0];
 assert(view.match(/FROM funded_private\.sealed_entities WHERE bucket NOT IN\(([^)]+)\)/)?.[1].split(',').includes("'"+bucket+"'"));
});
function ledger(component,onInsert){
 const queries=[];
 const client={async query(sql,args){
  queries.push({sql,args});if(sql.startsWith('INSERT'))onInsert?.(sql,args);
  return {rows:sql.startsWith('SELECT version,')?[{version:4}]:[]};
 },release(){}};
 return {queries,repo:createLedgerRepository({pool:{connect:async()=>client},ensureReady:noop,isolation:{component}})};
}
test('paired quote state belongs to the custody reader alone and ordinary app and custody mutations cannot write it',async()=>{
 for(const component of ['app','custody']){
  const {queries,repo}=ledger(component);
  assert.equal(Object.hasOwn(await repo.read(),bucket),component==='custody');
  queries.length=0;
  await assert.rejects(repo.update(s=>{s[bucket]={forged:{amount:'1'}};}),component==='app'?/sealed SQL authority/:/fixed private producer/);
  assert(queries.some(q=>q.sql==='ROLLBACK'));assert(!queries.some(q=>q.sql.startsWith('INSERT')||q.sql==='COMMIT'));
 }
});
test('late mutation during an awaited ledger insert cannot persist a paired launch quote',async()=>{
 for(const component of ['app','custody']){
  let captured,mutated=false;
  const {repo,queries}=ledger(component,(_,args)=>{
   if(args?.[0]==='listingQuotes'){captured[bucket]={late:{id:'forged'}};mutated=true;}
  });
  await repo.update(s=>{
   assert.equal(Object.hasOwn(s,bucket),component==='custody');
   captured=s;s.listingQuotes.ordinary={id:'ordinary'};
  });
  assert(mutated);assert(!queries.some(q=>q.sql.startsWith('INSERT')&&q.args?.[0]===bucket));
  assert(queries.some(q=>q.sql==='COMMIT'));
 }
});

// Replace only the producer brand for this unique storage-test import. No
// actual creator consent or quote ownership is manufactured by the fixture.
const url=new URL('../server/postgres/custody-preparations.mjs?paired-quote-storage',import.meta.url).href;
const guard='data:text/javascript,'+encodeURIComponent(`
 const branded=new WeakSet();
 export function requireLaunchWalletMutation(fn){
  if(!branded.has(fn))throw Error('Storage test guard');return 'prepare';
 }
 export function transition(row){
  const fn=()=>({row});branded.add(fn);return fn;
 }`);
const hook=registerHooks({resolve(name,context,next){
 if(context.parentURL===url&&name==='../custody-launch-wallet.mjs')return {shortCircuit:true,url:guard};
 return next(name,context);
}});
let storage,producer;
try{storage=await import(url);producer=await import(guard);}finally{hook.deregister();}

const mint=String(new PublicKey(Buffer.alloc(32,23)));
const binding={generationId:'test-generation',generationIdentityDigest:'b'.repeat(64),programDataSha256:'c'.repeat(64),
 programId:String(new PublicKey(Buffer.alloc(32,24))),authority:String(new PublicKey(Buffer.alloc(32,25))),genesisHash:'devnet'};
const wallet='protected-v3-launch-wallet',cancel='standard-v3-cancelled-unprepared';
function archive(kind,{quote=true,retained=false,paid=false,claim=false}={}){
 const alias=custodyHash({kind:wallet,binding,mint}),id=custodyHash({kind,mint});
 const intentHash=custodyHash({intent:mint}),intent={mint},before={slot:12},messageHash=custodyHash(before);
 const request=claim?{family:'paired',intentHash,adapter:{input:{intent,phase:'funding',before}}}:
  {mint,registration:paid?{creatorLaunchBurn:{tier:'pro'}}:{}};
 const row={kind,binding,preparationId:id,...(kind===cancel?{mint}:{request}),...(claim?{messageHash,pairedIntentId:intentHash}:{})};
 const scope={preparationId:id,aliasKeys:[alias]},queries=[],entries=new Map();
 if(retained){entries.set('custodyPreparations',row);entries.set('custodyPreparationAliases',{preparationId:id});}
 let locked=false;
 const client={async query(sql,params){
  queries.push({sql,params});
  const rows=(...rows)=>({rows,rowCount:rows.length});
  if(sql.includes('8249814351')){locked=true;return rows();}
  if(sql.includes("WHERE bucket='launchPairedQuotes'")){
   assert(locked);assert.equal(params[0],pairedLaunchQuoteEntityKey(binding,mint));
   return quote?rows({payload:{expiresAt:'2001-01-01T00:00:00.000Z'}}):rows();
  }
  if(sql.includes('current_setting'))return rows({sync:'on',fsync:'on',full:'on'});
  if(sql.includes('clock_timestamp'))return rows({now_ms:'1900000000000'});
  if(sql.startsWith('INSERT')){
   const [name,key,data]=params;assert(locked);assert(!entries.has(name));
   assert.equal(key,name==='custodyPreparations'?id:alias);entries.set(name,JSON.parse(data));return rows();
  }
  if(sql.includes('paired_claim_journal')){
   assert.match(sql,/FOR SHARE/);
   return rows({payload:{status:'prepared',revision:1,intentId:intentHash,intent,
    phases:{funding:{before,beforeHash:custodyHash(before),messageHash}}}});
  }
  for(const name of ['custodyPreparationAliases','custodyPreparations']){
   if(sql.includes("bucket='"+name+"'")&&entries.has(name))return rows({entity_key:alias,payload:entries.get(name)});
  }
  return {command:sql,rows:[]};
 },release(){}};
 const repo=storage.createCustodyPreparationRepository({pool:{connect:async()=>client},ensureReady:noop,
  assertOwned:noop,assertArchiveOwned:noop,assertIsolation:noop,onPoison:noop});
 return {queries,entries,row,submit:()=>repo.transact(scope,producer.transition(row))};
}
test('permanent paired quotes stop the first Standard and paid wallet preparations and cancellation under the archive lock',async()=>{
 for(const [kind,paid]of [[wallet,false],[wallet,true],[cancel,false]]){
  const f=archive(kind,{paid});
  await assert.rejects(f.submit(),/paired launch quote/i);
  assert.equal(f.entries.size,0);
  assert(f.queries.some(q=>q.sql==='ROLLBACK'));
  assert(!f.queries.some(q=>q.sql.startsWith('INSERT')||q.sql==='COMMIT'));
 }
});
test('wallet originals remain readable and unrelated paired funding still locks its claim while unquoted launches may prepare',async()=>{
 for(const [kind,options]of [[wallet,{quote:false}],[wallet,{quote:false,paid:true}],[cancel,{quote:false}],
  [wallet,{retained:true}],['paired-claim',{claim:true}]]){
  const f=archive(kind,options),result=await f.submit();
  assert.deepEqual(result.row,f.row);
  assert.equal(f.queries.filter(q=>q.sql.startsWith('INSERT')).length,options.retained?0:2);
  assert.equal(f.queries.some(q=>q.sql.includes('paired_claim_journal')),!!options.claim);
  assert.equal(f.queries.some(q=>q.sql.includes('launchPairedQuotes')),!options.retained&&!options.claim);
 }
});
