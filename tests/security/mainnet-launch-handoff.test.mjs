import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationFixture,loadLaunch} from './mainnet-launch-standard-fixture.mjs';

test('committed unadmitted release refuses handoffs before any store or RPC reference',async()=>{
 const m=await loadLaunch('server/mainnet-launch-handoff.mjs');
 const deny=()=>assert.fail('Unadmitted handoff reached an external dependency.');
 await assert.rejects(m.handoffMainnetLaunchSignatures({deployment:{},env:{},request:{},store:new Proxy({},{get:deny}),connection:new Proxy({},{get:deny})}),/committed|reviewed/i);
});

test('synthetic reviewed release cannot admit a caller labelled store for cumulative signatures',async t=>{
 const f=await preparationFixture(t),m=await loadLaunch('server/mainnet-launch-handoff.mjs',f.release);
 const deny=()=>assert.fail('Caller store was accessed before owned adapter admission.');
 const store={durable:true,backend:'postgres',read:deny,readMetadata:deny,update:deny};
 await assert.rejects(m.handoffMainnetLaunchSignatures({...f.options,store,connection:new Proxy({},{get:deny}),request:{}}),/PostgreSQL|adapter/i);
});
