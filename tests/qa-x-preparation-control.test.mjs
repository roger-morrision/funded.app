import test from'node:test';import assert from'node:assert/strict';
import{xWalletChainFixture}from'./helpers/x-wallet-chain-fixture.mjs';
import{xWalletContext}from'../server/x-wallet-reward-proof.mjs';
import{createXWalletRewardTransport}from'../server/x-wallet-reward-transport.mjs';

test('selected X retention constructor refuses missing static root control before any storage RPC signing or wallet approval',t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network'));
 const f=xWalletChainFixture();f.plan.mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';f.context=xWalletContext(f.plan,{programId:f.context.programId,authority:f.context.authority,programDataSha256:f.context.programDataSha256});
 const supplied={FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED:'true',SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR:'/run/funded-devnet-qa',FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256:''},old=Object.fromEntries(Object.keys(supplied).map(k=>[k,process.env[k]]));Object.assign(process.env,supplied);
 t.after(()=>{for(const[k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;});let work=0;
 const forbidden=async()=>{work++;assert.fail('Missing control cannot reach fresh work');};
 assert.throws(()=>createXWalletRewardTransport({...f,store:{read:forbidden,transaction:forbidden},authority:{publicKey:f.authority.publicKey,remoteSign:forbidden},connection:new Proxy({},{get:()=>forbidden}),assertCurrent:forbidden,requestApproval:forbidden}));
 assert.equal(work,0);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
