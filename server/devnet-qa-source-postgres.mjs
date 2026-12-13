import assert from'node:assert/strict';import{readFileSync}from'node:fs';import pg from'pg';
import{pgPoolConfig}from'./db-config.mjs';
import{createLedgerRepository}from'./postgres/ledger.mjs';
import{createAssetsRepository}from'./postgres/assets.mjs';
import{qaSourceFenceConfiguration,qaSourceDigest,requireQaSourceFenceConfiguration,qaSourceConfigurationControl}from'./devnet-qa-source-fence.mjs';
import{processLifecycle,trackProcessOperation}from'./process-lifecycle.mjs';
const owners=new WeakMap();
export function requireQaSourceFencePostgres(store,configuration){requireQaSourceFenceConfiguration(configuration);const s=owners.get(store);assert(s&&!s.closed&&!s.poisoned&&s.manifestHash===configuration.manifestHash&&s.controlIdentity===(qaSourceConfigurationControl(configuration)?.identityHash||null),'Actual owned configured PostgreSQL source-fence adapter required.');}
export function createQaSourceFencePostgres({env=process.env,manifest}){
 const configuration=qaSourceFenceConfiguration({env,manifest});assert(configuration,'Devnet root source-fence admission is disabled.');
 assert(!env.FUNDED_STORE_PATH,'File-store source-fence CLI is forbidden.');
 const url=env.DATABASE_URL||(env.DATABASE_URL_FILE?readFileSync(env.DATABASE_URL_FILE,'utf8').trim():'');assert(typeof url==='string'&&/^postgres(?:ql)?:/.test(url),'The app configured PostgreSQL database is required.');assert.equal(qaSourceDigest(url),env.FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256,'Exact app database configuration differs from root review.');
 const pool=new pg.Pool({...pgPoolConfig(url),application_name:'funded-devnet-qa-source-fence-v1'});
 const status={manifestHash:configuration.manifestHash,controlIdentity:qaSourceConfigurationControl(configuration)?.identityHash||null,closed:false,poisoned:false};
 const poison=()=>{
   status.poisoned=true;
   processLifecycle.recordFailure({group:'operation',name:'qa-source-postgres'});
 };
 pool.on('error',poison);
 const check=()=>assert(!status.closed&&!status.poisoned,'Source-fence DB is closed or poisoned by uncertainty.');
 const durable=async c=>{const{rows}=await c.query("SELECT current_setting('synchronous_commit') AS synchronous_commit,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full_page_writes");assert(rows[0]?.synchronous_commit==='on'&&rows[0].fsync==='on'&&rows[0].full_page_writes==='on','Durable source transaction requires synchronous_commit/fsync/full_page_writes ON.');};
 const guarded={
   async query(...args){
     check();
     assert(/^\s*SELECT\b/i.test(typeof args[0]==='string'?args[0]:args[0].text));
     try{return await pool.query(...args);}catch(error){poison();throw error;}
   },
   async connect(){
     check();
     const client=await pool.connect();
     let transaction=false;
     return {
       async query(...args){
         const sql=String(typeof args[0]==='string'?args[0]:args[0].text).trim();
         if(/^ROLLBACK\b/.test(sql)){
           try {
             const result=await client.query(...args);
             assert.equal(result.command,'ROLLBACK','Actual rollback acknowledgement required.');
             return result;
           }catch(error){poison();throw error;}
           finally{transaction=false;}
         }
         check();
         try{
           if(/^BEGIN\b/.test(sql)){
             assert(!transaction);
             const result=await client.query(...args);
             assert.equal(result.command,'BEGIN');
             transaction=true;
             await durable(client);
             return result;
           }
           assert(transaction,'Source-fence operation escaped actual repository transaction.');
           if(/^COMMIT\b/.test(sql)){
             await durable(client);
             const result=await client.query(...args);
             assert.equal(result.command,'COMMIT','Actual commit acknowledgement required.');
             transaction=false;
             return result;
           }
           return await client.query(...args);
         }catch(error){poison();throw error;}
       },
       release:()=>client.release(),
     };
   },
 };
 let ready;const ensureReady=async()=>{check();ready??=guarded.query("SELECT to_regclass('state_entities') IS NOT NULL AS entities,to_regclass('state_meta') IS NOT NULL AS meta,to_regclass('launches') IS NOT NULL AS launches").then(async r=>{assert(Object.values(r.rows[0]).every(v=>v===true),'Provisioned canonical app PostgreSQL schema required; no migration/file fallback.');const result=await guarded.query('SELECT version FROM state_meta WHERE id=1');assert.equal(result.rows.length,1);assert.equal(result.rows[0].version,4,'Actual app ledger schema version differs.');});try{await ready;}catch(error){poison();throw error;}};
 const repositories={...createLedgerRepository({pool:guarded,ensureReady}),...createAssetsRepository({pool:guarded,ensureReady})};
 const active=new Set();
 let closing;
 async function join(){while(active.size)await Promise.allSettled([...active]);}
 const methods=Object.fromEntries(Object.entries(repositories).map(([name,work])=>[name,async (...args)=>{
   check();
   assert(!closing,'Source-fence DB is closing.');
   const pending=trackProcessOperation('qa-source-postgres-'+name,()=>work(...args));
   active.add(pending);
   try{return await pending;}finally{active.delete(pending);}
 }]));
 const store=Object.freeze({
   ...methods,configuration,
   async drain(){
     await join();
     if(status.poisoned)throw Object.assign(new Error('Source-fence database completion unconfirmed.'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
   },
   close(){
     return closing??=(async()=>{
       await join();
       status.closed=true;
       try{await pool.end();}catch(error){poison();throw error;}
     })();
   },
 });
 owners.set(store,status);
 return store;
}
