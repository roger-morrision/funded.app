import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSnapshotApproval} from '../server/community-app-owner.mjs';

test('snapshot approvals require a readable durable journal before signing',async()=>{
 let signed=0;
 await assert.rejects(ensureSnapshotApproval({appOwner:{get secretKey(){signed++;throw Error('Must not sign');}}}),/durable readable storage/);
 assert.equal(signed,0);
});

test('the app owner (upgrade authority) key is never loaded outside Devnet', async () => {
  const {loadCommunityAppOwner}=await import('../server/community-app-owner.mjs');
  const env={FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'/does/not/matter',FUNDED_ADMIN_OPERATIONS_SIGNER_FILE:'/does/not/matter'};
  for(const cluster of ['mainnet-beta','mainnet',undefined])
    assert.throws(()=>loadCommunityAppOwner(env,{cluster}),/only loaded on Devnet/);
  assert.equal(loadCommunityAppOwner({},{cluster:'devnet'}),null);
});
