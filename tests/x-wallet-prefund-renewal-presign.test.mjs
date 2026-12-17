// The one-case pinned X funding renewal prepares its new approval app-first, like every other X phase.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import {createXWalletPrefundingRenewal} from '../server/x-wallet-prefund-renewal.mjs';
import {renewalFixture} from './fixtures/x-wallet-renewal.mjs';

const appSigned=(f,response)=>Transaction.from(Buffer.from(response.data.transaction,'base64')).signatures
 .find(s=>s.publicKey.equals(f.authority.publicKey)).signature!==null;

test('the renewed funding approval arrives co-signed and is sent after approval without signing again',async()=>{
 const f=renewalFixture(),renew=()=>createXWalletPrefundingRenewal(f.admission);
 const shown=await f.run(renew());
 assert.equal(shown.status,202);assert.equal(shown.data.authorityPresigned,true);assert.ok(appSigned(f,shown));
 assert.equal(f.signs,1);assert.equal(f.sends,0);
 const record=f.getRecord(await f.store.read());
 assert.equal(record.approvalRenewalArchive.length,1);assert.ok(record.attempts.funding.presign);
 assert.equal((await f.run(renew())).data.walletApprovalId,shown.data.walletApprovalId,'re-shown, not renewed again');
 assert.equal((await f.run(renew(),f.approve(shown))).status,200);
 assert.equal(f.signs,1,'no app signature after the wallet approved');assert.equal(f.sends,1);
});

test('a renewed co-signed approval near expiry is replaced by a fresh co-signed one',async()=>{
 const f=renewalFixture(),renew=()=>createXWalletPrefundingRenewal(f.admission);
 const first=await f.run(renew());assert.equal(first.status,202);
 f.connection.getBlockHeight=async()=>1000-10;
 f.connection.getLatestBlockhash=async()=>{f.latest++;return{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:2000};};
 const next=await f.run(renew());
 assert.equal(next.status,202);assert.notEqual(next.data.walletApprovalId,first.data.walletApprovalId);assert.ok(appSigned(f,next));
 assert.equal(f.getRecord(await f.store.read()).approvalRenewalArchive.length,1,'the pinned renewal is used once');
 assert.equal((await f.run(renew(),f.approve(first))).status,409,'the replaced approval is refused');assert.equal(f.sends,0);
 assert.equal((await f.run(renew(),f.approve(next))).status,200);assert.equal(f.sends,1);
});
