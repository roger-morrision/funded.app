import test from 'node:test';
import assert from 'node:assert/strict';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
const module=await import('../server/process-store-ownership.mjs').catch(()=>({}));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};

test('store ownership joins full PG finalizer independently of caller timeout',async()=>{
  assert.equal(typeof module.ownProcessStore,'function');
  const lifecycle=createProcessLifecycle(),commit=deferred(),release=deferred();let released=false,closed=false;
  const store=module.ownProcessStore({async update(){try{await commit.promise;}finally{await release.promise;released=true;}},async close(){assert.equal(released,true);closed=true;}},{lifecycle});
  const pending=store.update();lifecycle.sealRoots(['operation']);let done=false;
  const drain=lifecycle.drain(['operation']).then(()=>{done=true;});commit.resolve();await new Promise(setImmediate);assert.equal(done,false);
  release.resolve();await pending;await drain;await store.close();assert.equal(closed,true);
  await assert.rejects(store.update(),{code:'PROCESS_ADMISSION_CLOSED'});
});

test('unknown PG commit and rollback persist as a drain failure after caller handles error',async()=>{
  assert.equal(typeof module.observePostgresDurability,'function');
  for(const command of ['COMMIT','ROLLBACK']){
    const lifecycle=createProcessLifecycle(),client={async query(sql){if(sql===command)throw Error('private connection failure');},release(){}};
    const pool=module.observePostgresDurability({async connect(){return client;}},{lifecycle});
    await assert.rejects((await pool.connect()).query(command));
    await assert.rejects(lifecycle.drain(['operation']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
    assert.equal(JSON.stringify(lifecycle.stats()).includes('private'),false);
  }
});

test('ordinary PG validation error with confirmed rollback does not poison drain',async()=>{
  assert.equal(typeof module.observePostgresDurability,'function');
  const lifecycle=createProcessLifecycle(),client={async query(sql){if(sql==='invalid')throw Error('validation');return{command:sql};}};
  const pool=module.observePostgresDurability({async connect(){return client;}},{lifecycle});
  const connected=await pool.connect();await assert.rejects(connected.query('invalid'));await connected.query('ROLLBACK');await lifecycle.drain(['operation']);
});

test('write COMMIT must acknowledge COMMIT while known read-only finalization cannot poison writes',async()=>{
  const lifecycle=createProcessLifecycle(),client={async query(sql){const text=typeof sql==='string'?sql:sql.text;return{command:text==='COMMIT'?'ROLLBACK':text.split(' ')[0]};}};
  const pool=module.observePostgresDurability({async connect(){return client;}},{lifecycle});
  const connected=await pool.connect();await connected.query('BEGIN');
  await assert.rejects(connected.query({text:'COMMIT'}),{code:'PG_COMMIT_UNCONFIRMED'});
  await assert.rejects(lifecycle.drain(['operation']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  const reads=await processModuleReadOnly();await reads.client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await assert.rejects(reads.client.query('COMMIT'));await reads.lifecycle.drain(['operation']);
  async function processModuleReadOnly(){
    const lifecycle=createProcessLifecycle(),client={async query(sql){if(sql==='COMMIT')throw Error('read connection lost');return{command:'BEGIN'};}};
    await module.observePostgresDurability({async connect(){return client;}},{lifecycle}).connect();
    return{client,lifecycle};
  }
});

test('PG observer preserves callback-style pool acquisition used by pool queries',async()=>{
  const lifecycle=createProcessLifecycle(),client={async query(){return 7;}},release=()=>{};
  const pool=module.observePostgresDurability({connect(callback){callback(null,client,release);}},{lifecycle});
  await new Promise((resolve,reject)=>pool.connect((error,connected,returnedRelease)=>{
    try{assert.equal(error,null);assert.equal(connected,client);assert.equal(returnedRelease,release);resolve();}catch(e){reject(e);}
  }));
});
