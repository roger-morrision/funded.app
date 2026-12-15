import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationFixture,loadLaunch} from './mainnet-launch-standard-fixture.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {mainnetMutationBlocked} from '../../server/network-write-policy.mjs';
import {requireApplicationShutdown,APPLICATION_SHUTDOWN_ROLES} from '../../server/application-shutdown.mjs';

test('Mainnet launch application has a named shutdown owner and no nonprogram HTTP exception',async()=>{
 const controller={stop(){},async drain(){},async close(){}};
 const services=Object.fromEntries(APPLICATION_SHUTDOWN_ROLES.map(name=>[name,{stop(){},async drain(){}}]));
 services.mainnetLaunch=controller;
 assert(requireApplicationShutdown({services,store:{close(){}}}).includes(controller));
 assert.throws(()=>requireApplicationShutdown({services:{...services,mainnetLaunch:{stop(){},drain(){}}},store:{close(){}}}),/close|closure/i);
 for(const action of ['prepare','handoff','recover','register']){
  assert(mainnetMutationBlocked('mainnet-beta','POST','/api/mainnet-launch/'+action,{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}));
 }
});

test('unadmitted launch application starts no database, RPC or wallet work',async()=>{
 const {createMainnetLaunchRuntime}=await import('../../server/mainnet-launch-runtime.mjs');
 const env={get FUNDED_MAINNET_LAUNCH_DATABASE_URL(){assert.fail('Launch credentials read before admission.');}};
 const options={cluster:'mainnet-beta',env,get connectionFactory(){assert.fail('Unadmitted RPC factory read.');}};
 assert.equal(createMainnetLaunchRuntime(options),null);
 env.FUNDED_MAINNET_LAUNCH_DEPLOYMENT='{}';
 const runtime=createMainnetLaunchRuntime(options);
 await assert.rejects(runtime.start(),/committed|reviewed/i);
 await runtime.close();
 env.FUNDED_MAINNET_LAUNCH_DEPLOYMENT='{';
 const malformed=createMainnetLaunchRuntime(options);
 await assert.rejects(malformed.start(),SyntaxError);
 await malformed.close();
 assert.equal(createMainnetLaunchRuntime({env,cluster:'devnet'}),null);
});

const oldStack=Error.prepareStackTrace;
test.before(()=>{Error.prepareStackTrace=(error,frames)=>error.name+': '+error.message+'\n'+frames.slice(0,5).map(frame=>' at '+frame.getFunctionName()+' '+(String(frame.getFileName()).startsWith('data:')?'fixture-module':frame.getFileName())+':'+frame.getLineNumber()).join('\n');});
test.after(()=>{Error.prepareStackTrace=oldStack;});

test('direct Mainnet preparation stays owned while RPC is pending and operation drain waits',async t=>{
 const f=await preparationFixture(t),m=await loadLaunch('server/mainnet-launch-preparation.mjs',f.release);
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),genesis=f.connection.getGenesisHash;
 let first=true;f.connection.getGenesisHash=async()=>{if(first){first=false;entered.resolve();await release.promise;}return genesis();};
 const pending=m.prepareMainnetLaunch(f.options);await entered.promise;
 let drained=false;const drain=processLifecycle.drain('operation').then(()=>{drained=true;});
 try{
  await new Promise(setImmediate);
  assert.equal(drained,false,'Drain must retain the full direct preparation, including its pending RPC.');
 }finally{release.resolve();await pending;await drain;}
 assert.equal(drained,true);
});

test('unadmitted Mainnet preparation persistence archive and registration refuse before request option getters',async()=>{
 const prep=await loadLaunch('server/mainnet-launch-preparation.mjs'),registration=await loadLaunch('server/mainnet-launch-registration.mjs');
 for(const fn of [prep.prepareMainnetLaunch,prep.savePreparedMainnetLaunch,registration.archiveSignedMainnetLaunch,registration.registerMainnetLaunch]){
  const options={deployment:{},env:{}};
  for(const field of ['request','prepared','store','connection','now'])Object.defineProperty(options,field,{get(){assert.fail('Unadmitted launch touched a request or dependency option getter.');}});
  await assert.rejects(fn(options),/committed|reviewed/i);
 }
});

test('sealed Mainnet preparation persistence archive and registration refuse before dependency access',async t=>{
 const f=await preparationFixture(t),prep=await loadLaunch('server/mainnet-launch-preparation.mjs',f.release),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 processLifecycle.sealRoots('operation');
 const deny=new Proxy({},{get(){assert.fail('Closed operation admission touched a caller dependency.');}});
 for(const [fn,extra]of [[prep.prepareMainnetLaunch,{}],[prep.savePreparedMainnetLaunch,{prepared:deny}],[registration.archiveSignedMainnetLaunch,{}],[registration.registerMainnetLaunch,{}]]){
  for(const options of [{...f.options,...extra,env:deny,deployment:deny,request:deny,store:deny,connection:deny},deny])
   await assert.rejects(fn(options),error=>error.code==='PROCESS_ADMISSION_CLOSED');
 }
});
