import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeLaunchDatabase} from '../helpers/mainnet-launch-native-fixture.mjs';
import {loadLaunch,digest} from '../security/mainnet-launch-standard-fixture.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';

const {fixture}=nativeLaunchDatabase(test),oldStack=Error.prepareStackTrace;
test.before(()=>{Error.prepareStackTrace=(error,frames)=>error.name+': '+error.message+'\n'+frames.slice(0,5).map(frame=>' at '+frame.getFunctionName()+' '+(String(frame.getFileName()).startsWith('data:')?'fixture-module':frame.getFileName())+':'+frame.getLineNumber()).join('\n');});
test.after(()=>{Error.prepareStackTrace=oldStack;});

test('durable archive acknowledges the actual retained signed original despite caller wire accessors',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release),request={...f.registration};
 const original=f.registration.transactionBase64;let reads=0;
 Object.defineProperty(request,'transactionBase64',{enumerable:true,get(){return ++reads===8?'AA==':original;}});
 const ack=await registration.archiveSignedMainnetLaunch({...f.options,request});
 const retained=(await f.store.read()).mainnetLaunchIntents[f.request.mint];
 assert.equal(retained.transactionBase64,original);
 assert.equal(ack.signedWireSha256,digest(Buffer.from(original,'base64')));
 assert.equal(ack.signedWireSha256,retained.signedWireSha256);
});

test('direct archive remains owned through actual PostgreSQL work',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 const pending=registration.archiveSignedMainnetLaunch({...f.options,request:f.registration});
 try{assert(processLifecycle.stats().active>0,'The complete archive must be lifecycle-owned before its database read.');}
 finally{await pending;}
 await processLifecycle.drain('operation');
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].signature,f.signature);
});

test('direct registration remains owned while current finalized context is pending',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 f.connection.getTransaction=async()=>null;
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),genesis=f.connection.getGenesisHash;
 f.connection.getGenesisHash=async()=>{entered.resolve();await release.promise;return genesis();};
 const pending=registration.registerMainnetLaunch({...f.options,request:f.registration});
 const outcome=pending.then(()=>null,error=>error);
 await entered.promise;let drained=false;const drain=processLifecycle.drain('operation').then(()=>{drained=true;});
 try{await new Promise(setImmediate);assert.equal(drained,false,'Registration must retain its complete pending context proof.');}
 finally{release.resolve();await outcome;await drain;}
 assert.equal((await outcome)?.message,'Original finalized status is unavailable; retain the original without replacement.');
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transactionBase64,f.registration.transactionBase64);
});
