import test from 'node:test';import assert from 'node:assert/strict';
test('native custody costs cannot be supplied as quote JSON or read through a forwarding store',async()=>{
 const {verifyCustodyNativeQuote,requireCustodyNativeQuote}=await import('../server/custody-native-costs.mjs');let reads=0;
 const store={read:async()=>({}),update:async fn=>fn({}),databaseUrl:'postgresql://label'},connection=new Proxy({},{get(){reads++;throw Error('Fake ownership reached native RPC.');}});
 assert.equal(await verifyCustodyNativeQuote({store,connection,request:{nativeVerified:true}}),null);assert.equal(reads,0);
 assert.throws(()=>requireCustodyNativeQuote({feeLamports:'1',nativeVerified:true},{store}),/native|actual|quote|custody/i);
});
