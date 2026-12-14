import test from'node:test';import assert from'node:assert/strict';
import{xWalletChainFixture}from'./helpers/x-wallet-chain-fixture.mjs';import{xWalletContext}from'../server/x-wallet-reward-proof.mjs';
let api;try{api=await import('../server/x-wallet-reward-transport.mjs');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
function inputs(){const f=xWalletChainFixture(),state={schedules:{[f.plan.id]:f.plan}},calls=[];const store={read:async()=>structuredClone(state),transaction:async mutate=>{calls.push(mutate);return mutate(state);}};return{f,store,calls};}
test('default-off funded metadata publication preserves the exact original transaction callback identity',async()=>{
 assert.equal(typeof api?.createXWalletRewardTransport,'function');const{f,store,calls}=inputs(),transport=api.createXWalletRewardTransport({...f,store,authority:f.signer,assertCurrent:async()=>{},requestApproval:async()=>{},qaFacade:null});
 assert.equal(typeof transport.commitVerifiedPhaseMetadata,'function');const mutate=state=>{state.marker='synthetic';return'published';};assert.equal(await transport.commitVerifiedPhaseMetadata('cycle',mutate),'published');assert.equal(calls.length,1);assert.equal(calls[0],mutate);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
test('unselected mint never loads configured QA manifest database or credentials even while feature flag is enabled',()=>{
 assert.equal(typeof api?.createXWalletRewardTransport,'function');const{f,store}=inputs(),previous=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED,path=process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE;process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED='true';process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE='FORBIDDEN_DO_NOT_READ';
 try{api.createXWalletRewardTransport({...f,store,authority:f.signer,assertCurrent:async()=>assert.fail('No RPC'),requestApproval:async()=>assert.fail('No wallet approval')});assert.equal(f.signs,0);assert.equal(f.sends,0);}finally{if(previous===undefined)delete process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED;else process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED=previous;if(path===undefined)delete process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE;else process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE=path;}
});
test('selected mint rejects a caller facade label before any storage mutation native read signature or send',()=>{
 assert.equal(typeof api?.createXWalletRewardTransport,'function');const{f,store,calls}=inputs();f.plan.mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';f.context=xWalletContext(f.plan,{programId:f.context.programId,authority:f.context.authority,programDataSha256:f.context.programDataSha256});
 assert.throws(()=>api.createXWalletRewardTransport({...f,store,authority:f.signer,assertCurrent:async()=>assert.fail('No RPC'),requestApproval:async()=>assert.fail('No wallet approval'),qaFacade:{mint:f.plan.mint}}),/Actual configured PG/);assert.equal(calls.length,0);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
