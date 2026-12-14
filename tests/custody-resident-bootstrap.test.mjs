import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeCustodyResidentRuntime} from '../server/custody-resident-bootstrap.mjs';
test('fixed resident bootstrap refuses alternate constructors and environment accessors before dependencies',async()=>{
 let reads=0;for(const name of ['store','rewardStore','connection','createPool','loadKey']){
  const options={env:{}};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('Caller runtime constructor read');}});
  await assert.rejects(initializeCustodyResidentRuntime(options),/exact/i);
 }
 const options={};Object.defineProperty(options,'env',{enumerable:true,get(){reads++;throw Error('Caller environment getter read');}});await assert.rejects(initializeCustodyResidentRuntime(options),/exact/i);assert.equal(reads,0);
});
test('fixed resident bootstrap refuses a Mainnet profile without loading private wallet or database references',async()=>{
 let reads=0;const env={SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta'};
 Object.defineProperty(env,'FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE',{enumerable:true,get(){reads++;throw Error('Mainnet key reference read');}});
 await assert.rejects(initializeCustodyResidentRuntime({env}));assert.equal(reads,0);
 await assert.rejects(initializeCustodyResidentRuntime({env:{SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta'}}),/resident selection/i);
});
