import test from 'node:test';
import assert from 'node:assert/strict';
import {liveAccountProvider} from '../server/live/provider-config.mjs';

test('an existing private RPC secret supplies a paired WebSocket endpoint without copying credentials into environment',async()=>{
  const result=await liveAccountProvider({rpcUrl:'http://rpc-gateway:8899',env:{FUNDED_RPC_GATEWAY_ENABLED:'true',FUNDED_LIVE_ACCOUNT_RPC_URL_FILE:'/run/secrets/live_rpc'},
    readFile:async(path,encoding)=>{assert.equal(path,'/run/secrets/live_rpc');assert.equal(encoding,'utf8');return ' https://devnet.example.invalid/?api-key=test-only\n';}});
  assert.deepEqual(result,{wsUrl:'wss://devnet.example.invalid/?api-key=test-only',wsRpcUrl:'https://devnet.example.invalid/?api-key=test-only'});
});
test('a gateway without an account provider remains in HTTP repair mode',async()=>{
  assert.deepEqual(await liveAccountProvider({rpcUrl:'http://rpc-gateway:8899',env:{FUNDED_RPC_GATEWAY_ENABLED:'true'}}),{wsUrl:null,wsRpcUrl:undefined});
});
test('an unreadable provider secret does not silently select another network or endpoint',async()=>{
  await assert.rejects(liveAccountProvider({env:{FUNDED_LIVE_ACCOUNT_RPC_URL_FILE:'/missing'},rpcUrl:'http://rpc-gateway:8899',readFile:async()=>{throw Error('missing');}}),/missing/);
});
