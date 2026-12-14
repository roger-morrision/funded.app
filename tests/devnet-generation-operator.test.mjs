import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/devnet-generation-operator.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('explicit operator APIs refuse caller stores pools credentials native callbacks and data accessors before dependencies',async()=>{
 for(const name of ['provisionDevnetGenerationOperator','admitDevnetGenerationOperatorRelease']){
  assert.equal(typeof api[name],'function');let reads=0;
  for(const extra of ['pool','store','policy','connection','databaseUrl','verifyNative']){const input={env:{}};Object.defineProperty(input,extra,{enumerable:true,get(){reads++;throw Error('UNOWNED OPERATOR DEPENDENCY');}});await assert.rejects(api[name](input),/exact|operator/i);}
  await assert.rejects(api[name]({env:{}}),/operator|selection|Devnet/i);assert.equal(reads,0);
 }
});
test('operator bootstrap requires literal Devnet own configuration before any private reference or native constructor',async()=>{
 for(const cluster of ['mainnet-beta','testnet','']){let reads=0;const env={SOLANA_CLUSTER:cluster,VITE_SOLANA_CLUSTER:cluster,FUNDED_DEVNET_GENERATION_OPERATOR:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)};Object.defineProperty(env,'FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE',{enumerable:true,get(){reads++;throw Error('PRIVATE OPERATOR REFERENCE READ');}});await assert.rejects(api.provisionDevnetGenerationOperator({env}),/data|operator|Devnet/i);assert.equal(reads,0);}
});
