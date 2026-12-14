import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import {setImmediate as turn} from 'node:timers/promises';
import pg from 'pg';
import {fixture} from './security/devnet-qa-source-fixture-v4.mjs';
import {qaSourceDigest} from '../server/devnet-qa-source-fence.mjs';
import {createQaSourceFencePostgres,requireQaSourceFencePostgres} from '../server/devnet-qa-source-postgres.mjs';
import * as actors from '../server/devnet-qa-source-actors-v4.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';

const url='postgresql://localhost/qa_source_fixture';
const sourceFixture=()=>{
  const f=fixture();
  Object.assign(f.env,{DATABASE_URL:url,FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256:qaSourceDigest(url)});
  return f;
};
function poolFixture({commit,rollback,end}={}) {
  const events=[];
  const rows=async sql=>{
    if(sql.includes('to_regclass'))return {rows:[{entities:true,meta:true,launches:true}]};
    if(sql.startsWith('SELECT version'))return {rows:[{version:4}]};
    if(sql.includes('current_setting'))return {rows:[{synchronous_commit:'on',fsync:'on',full_page_writes:'on'}]};
    return {rows:[],command:sql.split(' ')[0]};
  };
  const client={async query(sql){
    if(sql==='COMMIT'&&commit){events.push('commit');return commit();}
    if(sql==='ROLLBACK'&&rollback){events.push('rollback');return rollback();}
    return rows(sql);
  },release:()=>events.push('release')};
  const pool=Object.assign(new EventEmitter(),{
    query:rows,connect:async()=>client,end:async()=>{events.push('end');await end?.();},
  });
  return {pool,events};
}

test('configured source-fence shutdown retains exact facade and waits for commit and pool closure',async t=>{
  const {configuredQaSourceFenceShutdown,getQaSourceActorFacade,requireQaSourceActorFacadeContext}=actors;
  assert.equal(typeof configuredQaSourceFenceShutdown?.close,'function');
  const f=sourceFixture(),commit=Promise.withResolvers(),entered=Promise.withResolvers(),poolEnd=Promise.withResolvers();
  const {pool,events}=poolFixture({commit:()=>{entered.resolve();return commit.promise;},end:()=>poolEnd.promise});
  const manifestPath='/app/data/qa/source-fence-v4-'+f.descriptor.caseId+'.json';
  f.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE=manifestPath;
  const realLstat=fs.lstatSync,realRead=fs.readFileSync;
  const stat=t.mock.method(fs,'lstatSync',(path,...args)=>path===manifestPath
    ? {isFile:()=>true,isSymbolicLink:()=>false,uid:0,mode:0o600,size:2048}
    : realLstat(path,...args));
  const read=t.mock.method(fs,'readFileSync',(path,...args)=>path===manifestPath
    ? JSON.stringify(f.manifest):realRead(path,...args));
  syncBuiltinESMExports();
  t.after(()=>{stat.mock.restore();read.mock.restore();syncBuiltinESMExports();});
  let pools=0;
  t.mock.method(pg,'Pool',function(){pools++;return pool;});
  await configuredQaSourceFenceShutdown.drain();
  assert.equal(pools,0);
  const facade=getQaSourceActorFacade({env:f.env});
  configuredQaSourceFenceShutdown.stop();
  assert.equal(getQaSourceActorFacade({env:f.env}),facade);
  const {store}=requireQaSourceActorFacadeContext(facade);
  const updating=store.update(()=>42);
  await entered.promise;
  let drained=false,closed=false;
  const draining=configuredQaSourceFenceShutdown.drain().then(()=>{drained=true;});
  const closing=configuredQaSourceFenceShutdown.close().then(()=>{closed=true;});
  await turn();
  assert.equal(drained,false);
  assert.deepEqual(events,['commit']);
  commit.resolve({command:'COMMIT'});
  assert.equal(await updating,42);
  await draining;
  await turn();
  assert.equal(closed,false);
  assert.deepEqual(events,['commit','release','end']);
  poolEnd.resolve();
  await Promise.all([draining,closing,configuredQaSourceFenceShutdown.close()]);
  assert.deepEqual(events,['commit','release','end']);
  assert.equal(pools,1);
  assert.throws(()=>getQaSourceActorFacade({env:f.env}),/closed/);
});

test('failed source-fence finalization poisons the adapter and latches operation drain',async t=>{
  const disconnect=async()=>{throw Error('finalizer disconnected');};
  const cases=[
    {options:{rollback:disconnect},mutator:()=>{throw Error('validation');},message:/finalizer disconnected/},
    {options:{commit:disconnect},mutator:()=>null,message:/finalizer disconnected/},
    {options:{commit:async()=>({command:'ROLLBACK'})},mutator:()=>null,message:/Actual commit acknowledgement required/},
  ];
  for(const {options,mutator,message} of cases){
    const f=sourceFixture(),{pool}=poolFixture(options);
    const mock=t.mock.method(pg,'Pool',function(){return pool;});
    const store=createQaSourceFencePostgres({env:f.env,manifest:f.manifest});
    await assert.rejects(store.update(mutator),message);
    assert.throws(()=>requireQaSourceFencePostgres(store,f.configuration),/Actual owned/);
    await assert.rejects(processLifecycle.drain('operation'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
    await store.close();
    mock.mock.restore();
  }
});

test('an acknowledged source-fence rollback preserves ordinary mutator refusal',async t=>{
  const f=sourceFixture(),{pool}=poolFixture();
  t.mock.method(pg,'Pool',function(){return pool;});
  const store=createQaSourceFencePostgres({env:f.env,manifest:f.manifest});
  await assert.rejects(store.update(()=>{throw Error('validation');}),/validation/);
  requireQaSourceFencePostgres(store,f.configuration);
  await store.close();
});
