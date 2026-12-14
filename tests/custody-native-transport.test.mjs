import test from 'node:test';import assert from 'node:assert/strict';
test('native transport evidence rejects copied archive labels before RPC',async()=>{
 const {verifyCustodyNativeTransport,requireCustodyNativeTransport}=await import('../server/custody-native-transport.mjs');let calls=0;
 assert.equal(await verifyCustodyNativeTransport({store:{},connection:{getSignatureStatuses:async()=>{calls++;}},original:{archived:true}}),null);assert.equal(calls,0);
 assert.throws(()=>requireCustodyNativeTransport({nativeVerified:true},{store:{}}),/actual|native|custody/i);
});
