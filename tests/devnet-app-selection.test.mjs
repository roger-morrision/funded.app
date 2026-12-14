import test from 'node:test';
import assert from 'node:assert/strict';
test('app startup retains explicit mode selection across environment loading',async()=>{
 const api=await import('../server/devnet-app-selection.mjs');
 const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_API_ONLY:'true',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://custody/',FUNDED_SIGNER_TOKEN_FILE:'/run/token'};
 const selection=api.captureDevnetAppSelection(env);assert.equal(selection.custodyAPI,true);assert(Object.isFrozen(selection));api.assertDevnetAppSelectionCurrent(selection,env);
 assert.throws(()=>api.assertDevnetAppSelectionCurrent(selection,{}),/selected before environment/i);
 assert.throws(()=>api.assertDevnetAppSelectionCurrent(selection,{...env,FUNDED_DEVNET_RESET_PREVIEW:'true'}),/custody|preview/i);
 const inactive=api.captureDevnetAppSelection({});api.assertDevnetAppSelectionCurrent(inactive,{});assert.equal(inactive.custodyAPI,false);
});
