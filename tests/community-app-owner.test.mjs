import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {ensureSnapshotApproval} from '../server/community-app-owner.mjs';

const instruction=owner=>new TransactionInstruction({programId:SystemProgram.programId,keys:[{pubkey:owner,isSigner:true,isWritable:true}],data:Buffer.alloc(0)});
const setup=({exists=false}={})=>{
  const appOwner=Keypair.generate(),approval=Keypair.generate().publicKey,sent=[];let present=exists;
  const connection={
    getAccountInfo:async()=>present?{}:null,
    getLatestBlockhash:async()=>({blockhash:'11111111111111111111111111111111',lastValidBlockHeight:10}),
    sendRawTransaction:async raw=>{sent.push(raw);present=true;return 'sig';},
    isBlockhashValid:async()=>({value:true})};
  const service={approvalInstruction:async({appOwner:owner})=>instruction(new PublicKey(owner))};
  return {appOwner,approval,sent,connection,service};
};

test('the snapshot approval is signed by the separate app owner and sent once', async () => {
  const t=setup();
  const result=await ensureSnapshotApproval({...t,mint:'m',expiresAt:Math.floor(Date.now()/1000)+300,pollMs:1});
  assert.equal(result,'approved');
  assert.equal(t.sent.length,1);
});

test('an existing approval is not sent again and a closed window never sends', async () => {
  const existing=setup({exists:true});
  assert.equal(await ensureSnapshotApproval({...existing,mint:'m',expiresAt:1,pollMs:1}),'existing');
  assert.equal(existing.sent.length,0);
  const closed=setup();
  await assert.rejects(ensureSnapshotApproval({...closed,mint:'m',expiresAt:1,pollMs:1}),/window has closed/);
  assert.equal(closed.sent.length,0);
});

test('the app owner (upgrade authority) key is never loaded outside Devnet', async () => {
  const {loadCommunityAppOwner}=await import('../server/community-app-owner.mjs');
  const env={FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'/does/not/matter',FUNDED_ADMIN_OPERATIONS_SIGNER_FILE:'/does/not/matter'};
  for(const cluster of ['mainnet-beta','mainnet',undefined])
    assert.throws(()=>loadCommunityAppOwner(env,{cluster}),/only loaded on Devnet/);
  assert.equal(loadCommunityAppOwner({},{cluster:'devnet'}),null);
});
