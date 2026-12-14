// Actual production main-ledger repository + actual deployed file reward store.
// Financial RPC/SDK bank is explicitly synthetic. Fixed disposable local DB only.
import test from'node:test';import assert from'node:assert/strict';import pg from'pg';import{Transaction}from'@solana/web3.js';
import{migrate,createLedgerRepository}from'../../server/postgres/ledger.mjs';import{createAutomaticRewardStore}from'../../server/automatic-reward-store.mjs';
import{xWalletRouteFixture}from'../helpers/x-wallet-route-fixture.mjs';import{expiryObjectHash}from'../../server/reward-expiry-attempt.mjs';
assert.equal(process.platform,'linux');assert.equal(process.env.X_WALLET_PG_TEST_GO,'disposable-network-none-unix');
const URL='postgresql://postgres@localhost/funded_x_wallet_test?host=%2Ftmp%2Fpgsocket';
const connect=async()=>{const pool=new pg.Pool({connectionString:URL,max:2,connectionTimeoutMillis:3000});assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name,'funded_x_wallet_test');return{pool,repository:createLedgerRepository({pool,ensureReady:async()=>{}})};};
let control;
test.before(async()=>{control=await connect();const settings=(await control.pool.query('SELECT current_setting($1) AS fsync,current_setting($2) AS full_page_writes,current_setting($3) AS synchronous_commit',['fsync','full_page_writes','synchronous_commit'])).rows[0];assert.deepEqual(settings,{fsync:'on',full_page_writes:'on',synchronous_commit:'on'});await migrate(control.pool);console.log(JSON.stringify({scope:'owned-network-none-disposable-PG-plus-real-file-store',settings}));});
test.after(async()=>{await control.pool.end();});
const reset=()=>control.pool.query('TRUNCATE state_entities,launches,devnet_metadata,creator_directory');
const sign=(request,wallet)=>{const tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(wallet);return{walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};};

test('actual PG JSONB source/projection roundtrip and file reward journal retain complete paid X proof across repository reopen',async t=>{
 await reset();const x=await xWalletRouteFixture(t,{repository:control.repository});let response=await x.post({});
 for(let i=0;response.status===202&&i<4;i++)response=await x.post(sign(response.data,x.f.wallet));
 assert.equal(response.status,200);assert.equal(response.data.payment.grossRewardLamports,'200000');assert.equal(response.data.payment.postFundingWalletNetworkFeesLamports,'30000');
 const state=await control.repository.read(),source=x.f.plan.sourceId,paid=state.v3XClaims[source];assert.equal(paid.status,'paid');assert.equal(paid.payment.signature,response.data.payment.signature);assert.equal(paid.payment.xWalletTransactionVerified,true);
 const raw=(await control.pool.query('SELECT payload FROM state_entities WHERE bucket=$1 AND entity_key=$2',['v3XClaims',source])).rows[0].payload;assert.deepEqual(raw.payment,paid.payment);
 const projected=await control.repository.readSettlementStatusInputs();assert(projected.launches[String(x.f.mint)]);assert(projected.collections[source]);
 const next=await connect();t.after(()=>next.pool.end());x.reopen({store:next.repository,rewardStore:createAutomaticRewardStore(x.rewardPath),signer:{publicKey:x.f.authority.publicKey,remoteSign:async()=>assert.fail('No replacement signature after reopen.')}});
 const again=await x.post({});assert.equal(again.status,200);assert.equal(again.data.payment.signature,paid.payment.signature);assert.equal(x.f.sends,3);assert.equal(x.f.signs,3);
});
test('unknown exact signed X original survives actual JSONB source reload plus file-store restart with deny-signer and zero replacement transport',async t=>{
 await reset();const x=await xWalletRouteFixture(t,{repository:control.repository}),request=await x.post({});assert.equal(request.status,202);
 x.f.connection.getTransaction=async()=>null;const pending=await x.post(sign(request.data,x.f.wallet));assert.equal(pending.status,409);assert.equal(pending.data.code,'X_WALLET_ORIGINAL_PENDING');
 const before=(await x.rewardStore.read()).schedules[x.f.plan.id].xWalletAttempts.reserve;assert.equal(before.state,'signed');assert(before.transactionBase64);const hash=expiryObjectHash(before);
 const next=await connect();t.after(()=>next.pool.end());x.reopen({store:next.repository,rewardStore:createAutomaticRewardStore(x.rewardPath),signer:{publicKey:x.f.authority.publicKey,remoteSign:async()=>assert.fail('No signing after unknown original.')}});
 const after=await x.post({});assert.equal(after.status,409);assert.equal(after.data.signature,before.signature);assert.equal(x.f.sends,1);assert.equal(x.f.signs,1);assert.equal(x.f.latest,1);
 assert.equal(expiryObjectHash((await createAutomaticRewardStore(x.rewardPath).read()).schedules[x.f.plan.id].xWalletAttempts.reserve),hash);
 assert.equal((await next.repository.read()).v3XClaims[x.f.plan.sourceId].wallet,String(x.f.wallet.publicKey));
});
