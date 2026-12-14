// Actual disposable isolated SQL ownership; no key opening or chain send.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {devnetCustodyFixture,devnetIsolationFixture} from '../helpers/devnet-isolation-fixture.mjs';
import * as factory from '../../server/postgres-store.mjs';
import {devnetGenerationDigests,devnetGenerationConfigurationDigest} from '../../server/devnet-generation-policy.mjs';
import {DEFAULT_SERVICE_FEES} from '../../service-fees.js';
import {startApplicationServices} from '../../server/application-services.mjs';
import {EventEmitter} from 'node:events';
import {request} from 'node:http';
import {devnetPriceFixture} from '../helpers/devnet-generation-price-fixture.mjs';
import {initializeDevnetGenerationPriceResident,requireDevnetGenerationPriceResident} from '../../server/devnet-generation-price.mjs';
import {createProcessLifecycle} from '../../server/process-lifecycle.mjs';

test('launch service quote repository resolves only from the initialized actual primary writer',async t=>{
 assert.equal(typeof factory.requireOwnedLaunchServiceQuoteRepository,'function');
 const f=await devnetCustodyFixture(t),repository=factory.requireOwnedLaunchServiceQuoteRepository(f.writerStore);
 assert(repository);
 assert.throws(()=>factory.requireOwnedLaunchServiceQuoteRepository(f.appStore),/writer/i);
 assert.throws(()=>factory.requireOwnedLaunchServiceQuoteRepository({...f.writerStore}),/owned/i);
 assert.equal(Object.values(f.writerStore).includes(repository),false);
 await f.writerStore.close();
 assert.throws(()=>factory.requireOwnedLaunchServiceQuoteRepository(f.writerStore),/closed|owned/i);
});

test('actual independent PRICE writer cannot resolve the private launch service quote repository',async t=>{
 const f=await devnetPriceFixture(t),owner=await initializeDevnetGenerationPriceResident({env:f.priceEnv});t.after(()=>owner.close());
 assert.throws(()=>factory.requireOwnedLaunchServiceQuoteRepository(requireDevnetGenerationPriceResident(owner).store),/primary.*writer/i);f.rpc.assert();
});

test('primary store closure stops new service quote reads and drains a previously accepted SQL operation',async t=>{
 const f=await devnetCustodyFixture(t),repository=factory.requireOwnedLaunchServiceQuoteRepository(f.writerStore),lock=await f.control.connect(),scope={quoteId:'launch_service_1000_1111111111111111',generationId:f.policy.generation.generationId,generationIdentityDigest:devnetGenerationDigests(f.policy).generationIdentityDigest};
 await lock.query('BEGIN');await lock.query('LOCK TABLE funded_private.generation_registry IN ACCESS EXCLUSIVE MODE');
 const pending=repository.read(scope);void pending.catch(()=>{});let closing,closed=false;
 try{
  let blocked=false;const deadline=Date.now()+5000;while(Date.now()<deadline){blocked=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename='isolation_writer' AND wait_event_type='Lock') AS blocked")).rows[0].blocked;if(blocked)break;await new Promise(resolve=>setTimeout(resolve,20));}assert(blocked);
  closing=f.writerStore.close().then(()=>{closed=true;});await new Promise(setImmediate);assert.equal(closed,false);
  await assert.rejects(repository.read(scope),/unavailable|stopped/i);
 }finally{await lock.query('ROLLBACK');lock.release();await assert.rejects(pending,/unavailable|stopped/i);if(closing)await closing;}
 assert.equal(closed,true);
});

test('launch service quote originals are private immutable and reject app shadow or generic writer grants',async t=>{
 const f=await devnetCustodyFixture(t),bucket='launchSetupServiceQuotes';
 await f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'original',JSON.stringify({payer:'private-synthetic-payer',feeLamports:100})]);
 assert.equal((await f.writerStore.read())[bucket].original.payer,'private-synthetic-payer');
 assert.equal(Object.hasOwn(await f.appStore.read(),bucket),false);
 assert.deepEqual((await f.app.query('SELECT * FROM funded_private.app_sealed_state WHERE bucket=$1',[bucket])).rows,[]);
 await assert.rejects(f.app.query('SELECT payload FROM funded_private.sealed_entities WHERE bucket=$1',[bucket]),/permission/i);
 await assert.rejects(f.app.query('INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'shadow','{}']),/funded_private_no_shadow/i);
 await assert.rejects(f.writer.query('UPDATE funded_private.sealed_entities SET payload=$1::jsonb WHERE bucket=$2',['{}',bucket]),/permission|cannot change/i);
 await assert.rejects(f.writerStore.update(state=>{state[bucket]??={};state[bucket].forged={paid:true};}),/fixed private producer/i);
 await assert.rejects(f.appStore.update(state=>{state[bucket]??={};state[bucket].forged={paid:true};}),/sealed SQL authority/i);
});

test('launch service reference group rejects partial or caller-shaped dependencies before SQL and key access',async t=>{
 const invalid=[{FUNDED_SERVICE_FEE_RECIPIENT:'invalid'},Object.assign(Object.create({inherited:true}),{}),{...Object.fromEntries(['FUNDED_LAUNCH_SERVICE_POLICY_FILE','FUNDED_LAUNCH_SERVICE_POLICY_SHA256','FUNDED_SERVICE_FEE_RECIPIENT','FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED','FUNDED_V3_FEE_ROUTER_PROGRAM_ID','FUNDED_V3_PROGRAM_DATA_SHA256'].map(key=>[key,'bad'])),extra:'true'}];
 for(const launchServiceReferences of invalid)await assert.rejects(devnetIsolationFixture(t,{custody:true,launchServiceReferences}),/launch.service.*reference|reference.*launch.service/i);
 let calls=0;const accessor={};Object.defineProperty(accessor,'FUNDED_LAUNCH_SERVICE_POLICY_FILE',{enumerable:true,get(){calls++;throw Error('must not read');}});
 await assert.rejects(devnetIsolationFixture(t,{custody:true,launchServiceReferences:accessor}),/launch.service.*reference|reference.*launch.service/i);assert.equal(calls,0);
});

test('fixed fixture launch service policy is pinned to actual generation before the primary component hash',async t=>{
 const f=await devnetCustodyFixture(t,{launchServicePolicy:true}),env=f.residentEnv;
 assert.equal(env.FUNDED_LAUNCH_SERVICE_POLICY_FILE,'/run/funded-devnet-generation/launch-service-policy.json');
 const bytes=await readFile(env.FUNDED_LAUNCH_SERVICE_POLICY_FILE),policy=JSON.parse(bytes);
 assert.equal(env.FUNDED_LAUNCH_SERVICE_POLICY_SHA256,createHash('sha256').update(bytes).digest('hex'));
 assert.equal(policy.generationIdentityDigest,devnetGenerationDigests(f.policy).generationIdentityDigest);
 assert.equal(policy.programId,f.policy.generation.deployment.programId);
 assert.equal(policy.programDataSha256,f.policy.generation.deployment.programDataSha256);
 assert.deepEqual(policy.serviceFees,{policy:DEFAULT_SERVICE_FEES,revision:0});
 assert.equal(devnetGenerationConfigurationDigest(env),f.policy.runtimeRelease.residentConfigurationSha256);
 assert.equal(env.FUNDED_V3_LAUNCH_ENABLED,'true');assert.equal(env.FUNDED_V3_COLLECTION_ENABLED,'true');assert.equal(env.FUNDED_V3_SETTLEMENT_ENABLED,'true');
 assert.equal(env.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE,undefined);
});

test('unopened authority fixture reference pins the actual deployment program before the primary hash',async t=>{
 const f=await devnetCustodyFixture(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:'/not-opened-authority-directory'}});
 assert.equal(f.residentEnv.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,f.policy.generation.deployment.programId);
 assert.equal(devnetGenerationConfigurationDigest(f.residentEnv),f.policy.runtimeRelease.residentConfigurationSha256);
});

test('selected app references are app-only and actual app startup never constructs legacy monetary workers',async t=>{
 const refs={FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://custody:9000',FUNDED_SIGNER_TOKEN_FILE:'/run/app-custody/token'},f=await devnetCustodyFixture(t,{selectedAppReferences:refs});
 assert.equal(f.appEnv.FUNDED_DEVNET_GENERATION_CUSTODY_API,'true');assert.equal(f.appEnv.FUNDED_DEVNET_RESET_PREVIEW,'false');
 for(const name of Object.keys(refs))assert.equal(Object.hasOwn(f.residentEnv,name),false,name);
 assert.equal(devnetGenerationConfigurationDigest(f.appEnv),f.policy.runtimeRelease.configurationSha256);
 assert.equal(devnetGenerationConfigurationDigest(f.residentEnv),f.policy.runtimeRelease.residentConfigurationSha256);
 assert.throws(()=>factory.requireOwnedLaunchServiceQuoteRepository(f.appStore),/writer/i);
 const idle={stop(){},async drain(){}},forbidden=()=>assert.fail('Selected app reached legacy monetary dependency.');
 const signals=new EventEmitter(),entered=Promise.withResolvers(),release=Promise.withResolvers(),exited=Promise.withResolvers();let stopped=0,drained=0,exitCode;
 const custodyClient={stop(){stopped++;},async drain(){drained++;entered.resolve();await release.promise;}};
 const server=await startApplicationServices({env:f.appEnv,generationAdmission:f.appGeneration,store:f.appStore,solanaCluster:'devnet',solanaRpcUrl:'',signals,lifecycle:createProcessLifecycle(),exit:code=>{exitCode=code;exited.resolve();},port:0,host:'127.0.0.1',handle:(_req,res)=>res.end('{"typedClientOnly":true}'),market:idle,status:idle,discovery:idle,tokenCache:idle,productMetrics:idle,custodyClient,
  get v3AuthorityKeypair(){return forbidden();},get dailyBonusRuntime(){return forbidden();},get appTradeReferrals(){return forbidden();}});
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const result=await new Promise((resolve,reject)=>{const req=request({host:'127.0.0.1',port:server.address().port,path:'/api/typed-action',method:'POST'},res=>{let body='';res.on('data',part=>body+=part);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end();});
 assert.equal(result.status,200);assert.deepEqual(JSON.parse(result.body),{typedClientOnly:true});
 assert.throws(()=>f.appGeneration.requireSource({}),/unsupported/i);
 signals.emit('SIGTERM');await entered.promise;assert.equal(stopped,1);assert.equal(drained,1);assert.equal(exitCode,undefined);release.resolve();
 await Promise.race([exited.promise,new Promise((_,reject)=>{const timeout=setTimeout(()=>reject(Error('Selected app shutdown did not join custody client.')),5000);timeout.unref();})]);assert.equal(exitCode,0);
});
