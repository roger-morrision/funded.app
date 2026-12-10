// Explicit disposable Unix-socket PostgreSQL integration. No public RPC, wallet
// key files or production database configuration is loaded.
import test from'node:test';import assert from'node:assert/strict';import pg from'pg';
import{fixture}from'../x-wallet-prefund-flow.test.mjs';import{migrate,createLedgerRepository}from'../../server/postgres/ledger.mjs';

test('real PostgreSQL JSONB restart retains the exact unknown setup original and all three finalized wallet-fee proofs',async t=>{
 assert.equal(process.env.FUNDED_X_PREFUND_PG_TEST_GO,'disposable-network-none-unix');
 const pool=new pg.Pool({connectionString:'postgresql://postgres@localhost/funded_x_prefunding_test?host=%2Ftmp%2Fpgsocket',max:1,connectionTimeoutMillis:3000});t.after(()=>pool.end());
 const db=await pool.query('select current_database() as name');assert.equal(db.rows[0].name,'funded_x_prefunding_test');await migrate(pool);
 const repo=()=>createLedgerRepository({pool,ensureReady:async()=>{}}),f=fixture(t);await repo().update(s=>{s.v3CreatorRewardFunding={};Object.assign(s,f.state());});f.useStore(repo());
 const request=await f.run();f.lost=true;await f.run(f.approve(request));const original=Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64;
 f.useStore(repo());let result=await f.run();assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(f.signs,1);assert.equal(f.sends,1);assert.equal(Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64,original);
 // The same original's real mock-chain receipt becomes available, never a new
 // original; coordinator resumes the remaining explicit wallet approvals.
 f.lost=false;result=await f.run();assert.equal(result.status,202);assert.equal(result.data.phase,'vault');assert.equal(f.signs,1);assert.equal(f.sends,1);
 for(const phase of['vault','funding']){assert.equal(result.data.phase,phase);result=await f.run(f.approve(result));}assert.equal(result.status,200);assert.equal(f.signs,3);assert.equal(f.sends,3);
 f.useStore(repo());assert.equal((await f.run()).status,200);const row=Object.values(f.state().v3CreatorRewardFunding)[0];assert.equal(row.xWalletFeeProofs.length,3);assert.equal(row.xWalletPreFunding.attempts.automation.transactionBase64,original);assert.equal(f.signs,3);assert.equal(f.sends,3);
 const persisted=await pool.query("select bucket,payload from state_entities where bucket='v3CreatorRewardFunding'");assert.equal(persisted.rows.length,1);assert.equal(persisted.rows[0].payload.xWalletFeeProofsHash,row.xWalletFeeProofsHash);
 assert.equal((await pool.query("select count(*)::int as n from state_entities where bucket='xWalletPreFundingSetupTargets'")).rows[0].n,0);
});
