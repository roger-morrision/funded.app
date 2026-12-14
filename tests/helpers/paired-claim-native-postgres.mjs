// Real disposable PG only; fault injection wraps completed native COMMITs.
import assert from 'node:assert/strict';
import pg from 'pg';
import {createPostgresStore} from '../../server/postgres-store.mjs';
import {ownProcessStore} from '../../server/process-store-ownership.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';
import {migrate} from '../../server/postgres/ledger.mjs';

export function nativePairedDatabase(test){
 assert.equal(process.platform,'linux');assert.equal(process.env.MAINNET_LAUNCH_TEST_DB_GO,'disposable-network-none-unix');
 const url='postgresql://postgres@localhost/funded_launch_test?host=%2Ftmp%2Fpgsocket';
 const control=new pg.Pool({connectionString:url,max:2,connectionTimeoutMillis:3000}),faults={afterCommit:null,holdCommit:null};
 const wrapped=new WeakSet(),connect=pg.Pool.prototype.connect;
 function wrap(client){
  if(!client||wrapped.has(client))return client;wrapped.add(client);const query=client.query.bind(client);let pairedWrite=false;
  client.query=(...args)=>{
   const sql=typeof args[0]==='string'?args[0]:args[0].text;
   if(/^BEGIN\b/.test(sql))pairedWrite=false;
   if(/^(?:INSERT INTO|UPDATE) paired_claim_journal\b/.test(sql))pairedWrite=true;
   const pending=query(...args);
   if(sql!=='COMMIT'||!pairedWrite)return pending;
   return Promise.resolve(pending).then(async value=>{
    if(faults.holdCommit){const hold=faults.holdCommit;faults.holdCommit=null;hold.entered.resolve();await hold.release.promise;}
    if(faults.afterCommit){const work=faults.afterCommit;faults.afterCommit=null;await work();}
    return value;
   });
  };return client;
 }
 test.before(async()=>{
  test.mock.method(pg.Pool.prototype,'connect',function(callback){return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,wrap(client),release)):connect.call(this).then(wrap);});
  assert.equal((await control.query('SELECT current_database() AS name')).rows[0].name,'funded_launch_test');await migrate(control);
 });
 test.after(async()=>{test.mock.restoreAll();await control.end();});
 async function fixture(t,{kind='creator',token2022=false,phase='funding',options='',reset=true}={}){
  const {pairedClaimFixture}=await import('./paired-claim-fixture.mjs');
  const f=await pairedClaimFixture({kind,token2022,phase});
  faults.afterCommit=null;faults.holdCommit=null;
  if(reset)await control.query('TRUNCATE paired_claim_journal');
  f.store=ownProcessStore(createPostgresStore(url+options));await f.store.health();t.after(()=>f.store.close());
  f.connection.getBalanceAndContext=async()=>({context:{slot:Math.max(f.before.slot,1000)},value:10000000000});
  f.connection.getBlockHeight=async()=>400;
  f.journal=createPairedClaimJournal({store:f.store,connection:f.connection});
  f.reopen=async()=>{await f.store.close();f.store=ownProcessStore(createPostgresStore(url));await f.store.health();f.journal=createPairedClaimJournal({store:f.store,connection:f.connection});t.after(()=>f.store.close());};
  return f;
 }
 return{fixture,control,faults,url};
}
