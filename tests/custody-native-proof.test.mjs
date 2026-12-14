import test from 'node:test';import assert from 'node:assert/strict';
test('custody native terminal proof rejects JSON and requires an actual retained original before RPC',async()=>{
 const {verifyCustodyNativeTerminal,requireCustodyNativeTerminal}=await import('../server/custody-native-proof.mjs');let reads=0;
 assert.equal(await verifyCustodyNativeTerminal({store:{},original:{archived:true},connection:new Proxy({},{get(){reads++;throw Error('Unowned original reached RPC.');}})}),null);assert.equal(reads,0);
 assert.throws(()=>requireCustodyNativeTerminal({finalized:true,transactionSlot:100},{}),/native|proof|custody/i);
});
