import test from'node:test';import assert from'node:assert/strict';import{Keypair,Transaction}from'@solana/web3.js';
import{xClaimSourceHash,xClaimFundingFees,createXClaimOuterFeeReader}from'../server/x-wallet-claim-source.mjs';import{allocationAuditHash}from'../server/allocation-audit-hash.mjs';
import { expiryObjectHash } from '../server/reward-expiry-attempt.mjs';
import { createV3XClaimRoutes } from '../server/routes/v3-x-claims.mjs';
import { xPrefundingBankFixture } from './helpers/x-wallet-prefund-bank-fixture.mjs';
import { xWalletRouteFixture } from './helpers/x-wallet-route-fixture.mjs';
const mint=String(Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey),wallet=String(Keypair.fromSeed(new Uint8Array(32).fill(38)).publicKey),sources=['A','B'];
function fixture(){const state={launches:{[mint]:{mint,xUserId:'123',onchainVerified:true}},collections:{},v3Settlements:{},v3CreatorRewardFunding:{},v3XClaims:{}};
 for(const source of sources){state.collections[source]={signature:source,mint,status:'collected',onchainVerified:true};state.v3Settlements[source]={status:'finalized',mint,settlementSignature:source,allocationPlan:{creatorDirected:{xLamports:'100',xUserId:'123'}}};state.v3CreatorRewardFunding[source]={status:'finalized',mint,signature:'funding-original',amount:'200',recipient:'vault',balanceDeltaVerified:true};state.v3XClaims[source]={mint,xUserId:'123',wallet,amountLamports:'100',fundingSignature:'funding-original',batchId:'batch'};}return state;}
test('X immutable source hash excludes display progress but rejects changed principal wallet allocation or original source',()=>{
 const s=fixture(),args={mint,userId:'123',wallet,sources},hash=xClaimSourceHash(s,args);s.v3XClaims.A.verifiedAt='later';s.v3XClaims.A.status='verification-pending';assert.equal(xClaimSourceHash(s,args),hash);
 for(const change of[s=>s.v3CreatorRewardFunding.A.amount='201',s=>s.v3Settlements.B.allocationPlan.creatorDirected.xLamports='101',s=>s.v3XClaims.A.wallet=mint]){const changed=fixture();change(changed);assert.notEqual(xClaimSourceHash(changed,args),hash);}
});
test('shared funding signatures are charged once and absent historical fee data remains explicitly unknown',()=>{
 const s=fixture();assert.equal(xClaimFundingFees(s,{sources,wallet}).fundingFeeProofs,undefined);
 const proofs=[{phase:'automation',signature:'setup-original',feePayer:wallet,feeLamports:'10000'},{phase:'funding',signature:'funding-original',feePayer:wallet,feeLamports:'10000'}];
 for(const source of sources){s.v3CreatorRewardFunding[source].xWalletFeeProofs=proofs;s.v3CreatorRewardFunding[source].xWalletFeeProofsHash=allocationAuditHash(proofs);}
 const got=xClaimFundingFees(s,{sources,wallet});assert.equal(got.fundingFeeProofs.length,2);assert.equal(got.fundingFeeProofs.reduce((n,p)=>n+BigInt(p.feeLamports),0n),20000n);
 s.v3CreatorRewardFunding.B.xWalletFeeProofs[0].feeLamports='999';assert.throws(()=>xClaimFundingFees(s,{sources,wallet}));
});

const receivingWallet = Keypair.fromSeed(new Uint8Array(32).fill(39)).publicKey.toBase58();

async function foreignFundingReader(t) {
  const bank = xPrefundingBankFixture(t, {count: 2});
  const {context} = bank;
  const sources = context.intent.sources.map(member => member.source);
  let result = await bank.run();
  for (const phase of ['automation', 'vault']) {
    assert.equal(result.data.phase, phase);
    result = await bank.run(bank.approve(result));
  }
  assert.equal(result.data.phase, 'funding');
  const draft = await bank.store.read();
  assert.equal((await bank.run(bank.approve(result))).status, 200);
  const finalized = await bank.store.read();
  const options = {
    store: bank.store, sources, mint: context.intent.mint, userId: '123', wallet: receivingWallet,
    authority: context.authority, programId: context.programId, approvedHash: context.programDataSha256,
  };
  return {bank, draft, finalized, options, sources};
}

test('finalized foreign X funding supports an unbound claim without charging the receiving wallet', async t => {
  const {bank, finalized, options, sources} = await foreignFundingReader(t);
  assert.equal(finalized.v3XClaims, undefined);

  const read = await createXClaimOuterFeeReader(options);
  const fees = await read();
  assert.equal(fees.grossRewardLamports, '400000');
  assert.equal(fees.knownUserNetworkFeesLamports, '0');
  assert.equal(fees.complete, true);
  assert.deepEqual(fees.proofs, []);
  assert.deepEqual(fees.blockingOriginals, []);
  const retained = xClaimFundingFees(finalized, {sources, wallet: receivingWallet});
  assert.deepEqual(retained.fundingFeeProofs, []);
  assert.deepEqual(retained.knownFundingFeeProofs, []);
  assert.equal(retained.historicalOtherFeeProofs.length, 3);
  assert(retained.historicalOtherFeeProofs.every(proof => proof.feePayer === bank.context.wallet));

  const subset = await createXClaimOuterFeeReader({...options, sources: [sources[0]]});
  const subsetFees = await subset();
  assert.equal(subsetFees.grossRewardLamports, '200000');
  assert.equal(subsetFees.complete, true);
  assert.deepEqual(subsetFees.proofs, []);
  assert.deepEqual(await bank.store.read(), finalized);
});

test('foreign X funding remains blocked until every retained original is successfully finalized', async t => {
  const {bank, draft, finalized, options, sources} = await foreignFundingReader(t);
  const attempts = row => row.xWalletPreFunding.attempts;
  const funding = row => attempts(row).funding;
  const changeProof = (attempt, edit) => {
    edit(attempt.proof);
    attempt.proofHash = expiryObjectHash(attempt.proof);
  };
  const fundingDraft = funding(draft.v3CreatorRewardFunding[sources[0]]);
  const mutations = {
    'unsigned draft': row => { attempts(row).funding = structuredClone(fundingDraft); },
    'wallet-only approval': row => {
      attempts(row).funding = {...structuredClone(fundingDraft), state: 'wallet-approved',
        walletSignedTransaction: funding(row).walletSignedTransaction};
    },
    'signing reservation': row => {
      attempts(row).funding = {...structuredClone(fundingDraft), state: 'signing',
        signingToken: funding(row).signingToken, walletSignedTransaction: funding(row).walletSignedTransaction};
    },
    'uncertain full wire': row => { funding(row).state = 'signed-unverified'; },
    'failed setup original': row => {
      const automation = attempts(row).automation;
      automation.state = 'finalized-failed';
      changeProof(automation, proof => { proof.failed = true; });
    },
    'failed funding original': row => {
      funding(row).state = 'finalized-failed';
      changeProof(funding(row), proof => { proof.failed = true; proof.fundingVerified = false; });
    },
    'uncommitted funding row': row => { row.status = 'verification-pending'; },
    'unverified funding proof': row => { changeProof(funding(row), proof => { proof.fundingVerified = false; }); },
    'changed funding amount': row => { row.amount = '199999'; },
    'changed native proof amount': row => { changeProof(funding(row), proof => { proof.funded.amount = '399999'; }); },
    'wrong native fee payer': row => { changeProof(funding(row), proof => { proof.feePayer = receivingWallet; }); },
    'wrong native proof schema': row => { changeProof(funding(row), proof => { delete proof.schema; }); },
    'missing native account context slot': row => { changeProof(funding(row), proof => { delete proof.accountContextSlot; }); },
    'missing native receipt slot': row => { changeProof(funding(row), proof => { delete proof.transactionSlot; }); },
    'native setup original under a different phase': row => {
      const stages = attempts(row);
      stages.automation = stages.vault;
      delete stages.vault;
      changeProof(stages.automation, proof => { proof.phase = 'automation'; });
      row.xWalletFeeProofs = row.xWalletFeeProofs.filter(tuple => tuple.phase !== 'automation');
      row.xWalletFeeProofs.find(tuple => tuple.phase === 'vault').phase = 'automation';
      row.xWalletFeeProofsHash = allocationAuditHash(row.xWalletFeeProofs);
    },
    'changed native proof hash': row => { funding(row).proofHash = '0'.repeat(64); },
    'missing fee evidence': row => { delete row.xWalletFeeProofs; delete row.xWalletFeeProofsHash; },
    'incomplete fee evidence': row => {
      row.xWalletFeeProofs = row.xWalletFeeProofs.filter(proof => proof.phase === 'funding');
      row.xWalletFeeProofsHash = allocationAuditHash(row.xWalletFeeProofs);
    },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, async () => {
      await bank.store.update(state => {
        state.v3CreatorRewardFunding = structuredClone(finalized.v3CreatorRewardFunding);
        for (const source of sources) mutate(state.v3CreatorRewardFunding[source]);
      });
      const read = await createXClaimOuterFeeReader(options);
      await assert.rejects(read);
    });
  }

  await t.test('inconsistent sibling outside selected sources', async () => {
    await bank.store.update(state => {
      state.v3CreatorRewardFunding = structuredClone(finalized.v3CreatorRewardFunding);
      state.v3CreatorRewardFunding[sources[1]].xWalletPreFunding.attempts.funding.state = 'signed-unverified';
    });
    const read = await createXClaimOuterFeeReader({...options, sources: [sources[0]]});
    await assert.rejects(read);
  });

  await t.test('changed collection outside selected sources', async () => {
    await bank.store.update(state => {
      state.v3CreatorRewardFunding = structuredClone(finalized.v3CreatorRewardFunding);
      state.collections[sources[1]].onchainVerified = false;
    });
    const read = await createXClaimOuterFeeReader({...options, sources: [sources[0]]});
    await assert.rejects(read);
  });
});

test('the X funding reader blocks identifiable native history without its envelope and foreign wallet-paid legacy projections', async t => {
  const {bank, finalized, options, sources} = await foreignFundingReader(t);
  const original = finalized.v3CreatorRewardFunding[sources[0]];
  const legacy = { status:'finalized', batch:original.batch, signature:original.signature, feeLamports:10_000 };
  for (const marker of [
    { xWalletPreFunding:null }, { xWalletPreFunding:'malformed' }, { mode:'x-recipient-wallet-v1' },
    { xWalletFeeProofs:null }, { xWalletFeeProofsHash:null },
  ]) {
    await bank.store.update(state => { state.v3CreatorRewardFunding[sources[0]] = {...legacy, ...marker}; });
    const sameWallet = await createXClaimOuterFeeReader({...options, wallet:bank.context.wallet});
    await assert.rejects(sameWallet);
  }
  for (const [payer, allowed] of [[bank.context.wallet, false], [options.wallet, true], [options.authority, true], [undefined, true]]) {
    await bank.store.update(state => {
      for (const source of sources) state.v3CreatorRewardFunding[source] = {...legacy, feePayer:payer};
    });
    const read = await createXClaimOuterFeeReader(options);
    if (!allowed) { await assert.rejects(read); continue; }
    const fees = await read();
    assert.equal(fees.complete, false);
    assert.deepEqual(fees.proofs, []);
  }
});

async function foreignFundingRoute(t, fixture) {
  const {bank, options} = fixture;
  const {f: payout, rewardStore} = await xWalletRouteFixture(t);
  payout.balances.set(receivingWallet, 2_000_000_000);
  payout.rows.get(String(payout.a.vault)).lamports = 500_000;
  let response;
  const route = createV3XClaimRoutes({
    store: bank.store, rewardStore, solanaCluster: 'devnet', solanaRpcUrl: 'https://offline.invalid',
    xSession: async () => ({user: {id: options.userId}}),
    referralSession: async () => ({wallet: receivingWallet, expiresAt: Date.now() + 120_000}),
    v3AuthorityKeypair: () => payout.signer, connectionFactory: () => payout.connection,
    originAllowed: () => true, body: async req => req.input,
    respond: (_res, status, data) => { response = {status, data}; },
    env: {
      FUNDED_V3_X_CLAIMS_ENABLED: 'true', FUNDED_V3_FEE_ROUTER_PROGRAM_ID: options.programId,
      FUNDED_V3_PROGRAM_DATA_SHA256: options.approvedHash,
    },
    loadSettlement: bank.loadSettlement, loadFunding: bank.options.loadFunding,
    verifyPolicy: async () => ({verified: true, protectedPolicy: true}),
  });

  const post = async (suffix = 'v3-x-claim-batch/execute') => {
    response = undefined;
    await route({method: 'POST', input: {expectedReceivingWallet: receivingWallet}}, {},
      new URL(`/api/tokens/${options.mint}/${suffix}`, 'http://offline'));
    return response;
  };
  return {post, payout, rewardStore};
}

test('the X claim route quotes a new connected wallet after another wallet finalized vault funding', async t => {
  const fixture = await foreignFundingReader(t);
  const {bank, finalized, sources} = fixture;
  const {post, payout, rewardStore} = await foreignFundingRoute(t, fixture);
  const response = await post();

  assert.equal(response?.status, 202, JSON.stringify(response?.data));
  assert.equal(response.data.wallet, receivingWallet);
  assert.equal(response.data.knownUserNetworkFeesLamports, '0');
  const approval = Transaction.from(Buffer.from(response.data.transaction, 'base64'));
  assert.equal(String(approval.feePayer), receivingWallet);
  const after = await bank.store.read();
  assert(sources.every(source => after.v3XClaims[source].wallet === receivingWallet));
  assert.deepEqual(after.v3CreatorRewardFunding, finalized.v3CreatorRewardFunding);
  const [schedule] = Object.values((await rewardStore.read()).schedules);
  assert.deepEqual(schedule.xClaim.fundingFeeProofs, []);
  assert.equal(schedule.xClaim.wallet, receivingWallet);
  assert.equal(payout.signs + payout.sends, 0);
});

test('fresh single and batch receipt proofs block a foreign payer missing from envelope-free history', async t => {
  const fixture = await foreignFundingReader(t);
  const {bank, sources} = fixture;
  await bank.store.update(state => {
    for (const source of sources) {
      const row = state.v3CreatorRewardFunding[source];
      for (const key of ['mode', 'xWalletPreFunding', 'xWalletFeeProofs', 'xWalletFeeProofsHash', 'feePayer']) delete row[key];
    }
  });
  const {post, payout, rewardStore} = await foreignFundingRoute(t, fixture);
  for (const path of [`v3-x-claim/${sources[0]}/prepare`, 'v3-x-claim-batch/execute']) {
    const response = await post(path);
    assert.equal(response.status, 409);
    assert.deepEqual((await bank.store.read()).v3XClaims || {}, {});
    assert.deepEqual((await rewardStore.read()).schedules || {}, {});
  }
  assert.equal(payout.signs + payout.sends, 0);
});
