// Disposable, network-disabled PostgreSQL only. The chain and signatures are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {migrate,createLedgerRepository} from '../../server/postgres/ledger.mjs';
import {createXClaimOuterFeeReader} from '../../server/x-wallet-claim-source.mjs';
import {createXWalletPrefundingRenewal} from '../../server/x-wallet-prefund-renewal.mjs';
import {allocationAuditHash as hash} from '../../server/allocation-audit-hash.mjs';
import {renewalFixture} from '../fixtures/x-wallet-renewal.mjs';

test('real PostgreSQL serializes one-use renewal and preserves the expired original across connection restart and approved funding',async t=>{
 assert.equal(process.platform,'linux');
 assert.equal(process.env.FUNDED_X_RENEWAL_PG_TEST_GO,'disposable-network-none-unix');
 const config={connectionString:'postgresql://postgres@localhost/funded_x_renewal_test?host=%2Ftmp%2Fpgsocket',max:2,connectionTimeoutMillis:3000};
 let pool=new pg.Pool(config);t.after(()=>pool.end());
 assert.equal((await pool.query('select current_database() as name')).rows[0].name,'funded_x_renewal_test');
 assert.deepEqual((await pool.query("select current_setting('fsync') as fsync,current_setting('full_page_writes') as full_page_writes,current_setting('synchronous_commit') as synchronous_commit")).rows[0],{fsync:'on',full_page_writes:'on',synchronous_commit:'on'});
 await migrate(pool);
 const f=renewalFixture(),initial=await f.store.read(),repo=()=>createLedgerRepository({pool,ensureReady:async()=>{}});
 await repo().update(state=>Object.assign(state,initial));f.store=repo();
 const reader=()=>createXClaimOuterFeeReader({store:f.store,mint:f.context.intent.mint,userId:'123',wallet:f.context.wallet,
  sources:f.context.intent.sources.map(row=>row.source),programId:f.context.programId,authority:f.context.authority,approvedHash:f.context.programDataSha256});
 f.readOuterUserFees=await reader();
 const renew=()=>createXWalletPrefundingRenewal(f.admission);
 const results=await Promise.all([f.run(renew()),f.run(renew())]);
 assert(results.every(row=>row.status===202));assert.equal(results[0].data.walletApprovalId,results[1].data.walletApprovalId);
 let record=f.getRecord(await f.store.read());assert.equal(record.approvalRenewalArchive.length,1);
 assert.equal(hash(record.approvalRenewalArchive[0].original),f.admission.priorAttemptHash);
 // The renewed approval is co-signed when prepared (app first); nothing is sent before the wallet approves.
 const presigned=f.signs;assert(presigned>=1);assert.equal(f.sends,0);
 const draftCount=f.latest;await pool.end();pool=new pg.Pool(config);f.store=repo();f.readOuterUserFees=await reader();
 const resumed=await f.run(renew());assert.equal(resumed.data.walletApprovalId,results[0].data.walletApprovalId);assert.equal(f.latest,draftCount);
 assert.equal((await f.run(renew(),f.approve(resumed))).status,200);assert.equal(f.signs,presigned);assert.equal(f.sends,1);
 await pool.end();pool=new pg.Pool(config);f.store=repo();f.readOuterUserFees=await reader();
 assert.equal((await f.run(renew())).status,200);assert.equal(f.signs,presigned);assert.equal(f.sends,1);
 record=f.getRecord(await f.store.read());assert.equal(record.approvalRenewalArchive.length,1);
 assert.equal(hash(record.approvalRenewalArchive[0].original),f.admission.priorAttemptHash);
 const persisted=await pool.query("select payload from state_entities where bucket='v3CreatorRewardFunding'");
 assert.equal(persisted.rows.length,3);assert(persisted.rows.every(row=>row.payload.xWalletPreFunding.approvalRenewalArchive.length===1));
});
