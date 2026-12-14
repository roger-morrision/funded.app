// Every outcome gets a fresh process: lifecycle uncertainty must never be reset.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {createLaunchServiceQuoteProducer} from '../../server/custody-launch-service-quote.mjs';
import {requireOwnedLaunchServiceQuoteRepository} from '../../server/postgres-store.mjs';
import {requireLaunchServiceQuoteCommit} from '../../server/postgres/launch-service-quotes.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
const scenario=process.env.FUNDED_QUOTE_FINALIZER_TEST_CASE;
if(!scenario){
 for(const name of ['ordinary-denial','commit-lost-ack','commit-wrong-ack','rollback-lost-ack','rollback-wrong-ack'])test(`actual private quote finalizer ${name}`,async()=>{
  const env={...process.env,FUNDED_QUOTE_FINALIZER_TEST_CASE:name};delete env.NODE_TEST_CONTEXT;
  const result=await promisify(execFile)(process.execPath,['--test',fileURLToPath(import.meta.url)],{env,maxBuffer:1024*1024});assert.match(result.stdout,/pass 1/);assert.match(result.stdout,/fail 0/);
 });
}else test(`isolated actual private quote ${scenario}`,async t=>{
 const connect=pg.Pool.prototype.connect,seen=new WeakSet();let armed=false,finalized=false;
 const wrap=client=>{if(!seen.has(client)){seen.add(client);const query=client.query.bind(client);client.query=(...args)=>{
  const sql=args[0],result=query(...args),target=scenario.startsWith('commit-')?'COMMIT':'ROLLBACK';
  if(armed&&sql===target){armed=false;return Promise.resolve(result).then(ack=>{finalized=true;if(scenario.endsWith('lost-ack'))throw Error('Lost private quote finalizer acknowledgement.');return{...ack,command:'UNKNOWN'};});}return result;
 };}return client;};
 pg.Pool.prototype.connect=function(...args){const callback=args.at(-1);return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);};
 try{
  const f=await devnetCustodyFixture(t,{launchServicePolicy:true}),producer=createLaunchServiceQuoteProducer({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
  const quote=await producer.issue({mint:f.policy.generation.deployment.authority,payer:f.policy.generation.deployment.keeper}),repository=requireOwnedLaunchServiceQuoteRepository(f.writerStore),scope={quoteId:quote.id,generationId:f.policy.generation.generationId,generationIdentityDigest:f.generation.publicDescriptor().generationIdentityDigest};
  if(scenario==='ordinary-denial'){
   await assert.rejects(producer.issue({mint:f.policy.generation.deployment.authority,payer:quote.recipient}),/payer cannot be its treasury/i);
   await assert.rejects(repository.read({...scope,generationId:'foreign-generation'}),/epoch differs/i);
   const read=await repository.read(scope);assert.deepEqual(requireLaunchServiceQuoteCommit(read.receipt,repository),quote);await processLifecycle.drain(['operation']);assert.deepEqual(processLifecycle.stats().failed,[]);return;
  }
  armed=true;
  await assert.rejects(repository.read(scenario.startsWith('rollback-')?{...scope,generationId:'foreign-generation'}:scope),/acknowledgement|epoch differs/i);assert.equal(finalized,true);
  await assert.rejects(repository.read(scope),/unavailable|ownership/i);
  await assert.rejects(processLifecycle.drain(['operation']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
 }finally{pg.Pool.prototype.connect=connect;}
});
