import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair, PublicKey, Transaction} from '@solana/web3.js';
import {NATIVE_MINT, TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {getPumpProgram, creatorVaultPda} from '@pump-fun/pump-sdk';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {deriveMintRouterV3, deriveMintPolicyV3, deriveMintClaimV3, protocolGrossUnits} from '../mint-router-v3.js';
import {addManagedLaunchEvent} from './helpers/devnet-generation-launch-event.mjs';
import {buildV3PolicySettlement} from '../server/v3-policy-builders.mjs';
import {loadFinalizedV3PumpCollection} from '../server/v3-finalized-collection.mjs';
import {analyticsReceiptTotals} from '../server/analytics-summary.mjs';
import {confirmedProductTotals} from '../server/product-metrics.mjs';
import {createPaymentHistoryReader} from '../server/payment-history.mjs';
import {paymentHistoryV3Fixture} from './helpers/payment-history-v3-fixture.mjs';

const key = n => Keypair.fromSeed(new Uint8Array(32).fill(n));

async function nativeFixture({cluster='devnet', amount=1000000000n, mintSeed=22}={}) {
  const program = key(11).publicKey, authority = key(12), keeper = key(13), mint = key(mintSeed), creator = key(31);
  const transactions = new Map(), accounts = new Map(), state = {launches:{}, collections:{}, v3Settlements:{}};
  const f = {policy:{generation:{deployment:{programId:String(program), authority:String(authority.publicKey)}}},
    clock:{slot:532840000}, transactions, accounts, store:{writeMetadata:async()=>{}}};
  const input = {mint, creator, request:{kind:'protected-v3-launch'}, record:{mint:String(mint.publicKey),
    creatorWallet:String(creator.publicKey), name:'Metrics Coin', symbol:'MET', description:'', tagline:'',
    roadmap:'', website:'', x:'', telegram:'', discord:'', imageSha256:''}};
  const event = await addManagedLaunchEvent(f, input);
  const launch = {...event.record, cluster, onchainVerified:true};
  state.launches[launch.mint] = launch;
  const router = deriveMintRouterV3(program, mint.publicKey), policy = deriveMintPolicyV3(program, mint.publicKey);
  function native(instructions, slot, delta) {
    const signer = delta > 0n ? keeper : authority;
    const tx = new Transaction({feePayer:signer.publicKey,
      recentBlockhash:bs58.encode(createHash('sha256').update(String(slot)).digest())}).add(...instructions);
    tx.sign(signer);
    const message = tx.compileMessage(), preBalances = message.accountKeys.map(()=>1000000000), postBalances = [...preBalances];
    const index = message.accountKeys.findIndex(address=>address.equals(router.address));
    preBalances[index] = delta > 0n ? 0 : Number(-delta);
    postBalances[index] = delta > 0n ? Number(delta) : 0;
    const signature = bs58.encode(tx.signature);
    const transaction = {slot, transaction:{message, signatures:tx.signatures.map(row=>bs58.encode(row.signature))},
      meta:{err:null, fee:5000, preBalances, postBalances, loadedAddresses:{writable:[], readonly:[]}}};
    transactions.set(signature, transaction);
    return {signature, transaction};
  }
  const instruction = await getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router.address,
    quoteMint:NATIVE_MINT, quoteTokenProgram:TOKEN_PROGRAM_ID, creatorVault:creatorVaultPda(router.address)}).instruction();
  const collected = native([instruction], 532840001, amount);
  const claimId = createHash('sha256').update('funded-v3-pump-collection:').update(collected.signature).digest();
  const categories = [amount*8n/10n, ...protocolGrossUnits(launch.pumpFeeRoute.protocolSplit).map(units=>amount*BigInt(units)/10000000n)];
  const policyBytes = accounts.get(String(policy.address)).data;
  policyBytes.writeBigUInt64LE(amount, 128);
  categories.forEach((value, index)=>policyBytes.writeBigUInt64LE(value, 136+index*8));
  const claim = deriveMintClaimV3(program, mint.publicKey, claimId), claimBytes = Buffer.alloc(144);
  createHash('sha256').update('account:MintClaimRecordV3').digest().subarray(0,8).copy(claimBytes);
  claimId.copy(claimBytes,8); mint.publicKey.toBuffer().copy(claimBytes,40); claimBytes.writeBigUInt64LE(amount,72);
  categories.forEach((value,index)=>claimBytes.writeBigUInt64LE(value,80+index*8));
  accounts.set(String(claim), {owner:program, executable:false, data:claimBytes, lamports:2000000});
  const settlementInstruction = buildV3PolicySettlement({programId:program, mint:mint.publicKey,
    authority:authority.publicKey, creator:creator.publicKey, claimId, expectedLamports:amount,
    split:launch.pumpFeeRoute.protocolSplit, auto:true}).instruction;
  const settled = native([settlementInstruction], 532840002, -amount);
  state.collections[collected.signature] = {cluster, scope:'per-mint-v3', mint:launch.mint, programId:String(program),
    router:String(router.address), signature:collected.signature, status:'collected', onchainVerified:true,
    attribution:'mint-verified', collectedLamports:String(amount), claimId:claimId.toString('hex')};
  state.v3Settlements[collected.signature] = {cluster, mint:launch.mint, status:'finalized',
    collectionSignature:collected.signature, settlementSignature:settled.signature,
    allocationPlan:{status:'allocated-not-funded', grossLamports:'99999999999999999', protocol:{buybackLamports:'99999999999999999'}}};
  const connection = {getGenesisHash:async()=>SOLANA_GENESIS[cluster],
    getTransaction:async signature=>transactions.get(signature)||null,
    getAccountInfo:async address=>accounts.get(String(address))||null,
    getAccountInfoAndContext:async address=>({context:{slot:532840100}, value:accounts.get(String(address))||null})};
  const store = {read:async()=>structuredClone(state)};
  const programBytes = Buffer.from('offline reviewed metrics program bytes');
  accounts.set(String(program), {owner:PublicKey.default, executable:true, data:programBytes});
  const expectedProgramDataSha256 = createHash('sha256').update(programBytes).digest('hex');
  return {state, store, connection, launch, programId:String(program), expectedProgramDataSha256,
    mint:String(mint.publicKey), collected, settled, accounts, transactions};
}

test('old receipt labels and legacy settlements cannot promote product monetary totals', () => {
  const signature = 's'.repeat(64), mint = String(key(22).publicKey);
  const state = {launches:{[mint]:{mint, cluster:'devnet', onchainVerified:true, pumpFeeRoute:{scope:'per-mint-v2'}}},
    collections:{[signature]:{signature, mint, cluster:'devnet', status:'collected', scope:'per-mint-v2',
      attribution:'mint-verified', onchainVerified:true, collectedLamports:1000000000}},
    settlements:{[signature]:{claimSignature:signature, asset:'SOL', grossCreatorFees:1, fundedApp:{buyback:1}}}};
  const evidence = {cluster:'devnet', commitment:'finalized', status:'onchain-indexed', scope:'verified-v3-collections',
    verifiedCollections:[{signature, mint, collectedLamports:1000000000}],
    verifiedPayouts:[{signature, amountLamports:123, source:'solana-keeper-referral-claim'}]};
  const totals = analyticsReceiptTotals(state,evidence,'devnet');
  assert.equal(totals.collectedLamports, null);
  assert.equal(totals.finalizedPaidLamports, null);
  assert.equal(totals.grossCreatorFees, null);
  assert.equal(totals.buybackAccrued, null);
  assert.equal(confirmedProductTotals(state,evidence,'devnet').registeredLaunches, 0);
});

test('Mainnet native collection loader awaits the production proof before adding cluster', async () => {
  const f = await nativeFixture({cluster:'mainnet-beta'});
  const proof = await loadFinalizedV3PumpCollection({connection:f.connection, programId:f.programId,
    mint:f.mint, signature:f.collected.signature, launch:f.launch, cluster:'mainnet-beta'});
  assert.equal(proof?.signature, f.collected.signature);
  assert.equal(proof.expectedLamports, 1000000000n);
  assert.equal(proof.cluster, 'mainnet-beta');
});

test('product reader proves native V3 collection and settlement instead of stored allocation JSON', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  const read = createV3ProductEvidenceReader({...f, cluster:'devnet'});
  const snapshot = await read();
  const history = await createPaymentHistoryReader({store:{read:async()=>({})}, rewardsStore:{read:async()=>({})}, cluster:'devnet'})();
  const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet',history);
  assert.equal(totals.collectedLamports, 1000000000);
  assert.equal(totals.grossCreatorFees, 1);
  assert.equal(totals.buybackAccrued, 0.05);
  assert.equal(totals.finalizedPaidLamports, 0);
  assert.equal(totals.exactLamports.buybackAccruedLamports, '50000000');
  const confirmed = confirmedProductTotals(snapshot.state,snapshot.evidence,'devnet',history);
  assert.equal(confirmed.collectedFeeLamports,'1000000000');
  assert.equal(confirmed.finalizedPayoutLamports,'0');
  assert.equal(analyticsReceiptTotals(snapshot.state,structuredClone(snapshot.evidence),'devnet',history).collectedLamports,null);
  assert.equal(analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet',structuredClone(history)).finalizedPaidLamports,null);
  assert.equal(await read(), snapshot, 'one cached snapshot preserves state/proof identity');
  await read.drain(); read.stop();
});

test('missing native collection and settlement evidence stays unknown without fallback', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  f.transactions.delete(f.settled.signature);
  let read = createV3ProductEvidenceReader({...f, cluster:'devnet'});
  let snapshot = await read(), totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.collectedLamports,1000000000);
  assert.equal(totals.grossCreatorFees,null);
  assert.equal(totals.buybackAccrued,null);
  assert.equal(totals.finalizedPaidLamports,null);
  f.transactions.delete(f.collected.signature);
  read = createV3ProductEvidenceReader({...f, cluster:'devnet'});
  snapshot = await read(); totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.collectedLamports,null);
  assert.equal(totals.exactLamports.recordedCollectedLamports,'1000000000');
});

test('exact native totals survive aggregate overflow without rounded numeric totals', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture({amount:9000000000000000n}), other = await nativeFixture({amount:9000000000000000n,mintSeed:23});
  for (const bucket of ['launches','collections','v3Settlements']) Object.assign(f.state[bucket],other.state[bucket]);
  for (const [key,value] of other.accounts) f.accounts.set(key,value);
  for (const [key,value] of other.transactions) f.transactions.set(key,value);
  const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
  const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.collectedLamports,null);
  assert.equal(totals.exactLamports.collectedLamports,'18000000000000000');
  assert.equal(totals.precisionStatus,'overflow');
});

test('reader stop joins an accepted native read and prevents late facts publication', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture(), entered = Promise.withResolvers(), held = Promise.withResolvers();
  const getTransaction = f.connection.getTransaction;
  f.connection.getTransaction = async signature => {
    if (signature === f.collected.signature) {entered.resolve(); await held.promise;}
    return getTransaction(signature);
  };
  const read = createV3ProductEvidenceReader({...f,cluster:'devnet'}), pending = read();
  await entered.promise;
  read.stop();
  let drained = false;
  const drain = read.drain().then(()=>{drained=true;});
  await new Promise(setImmediate);
  assert.equal(drained,false);
  held.resolve();
  const snapshot = await pending;
  await drain;
  assert.equal(analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet').collectedLamports,null);
  await assert.rejects(read(), {code:'PROCESS_ADMISSION_CLOSED'});
});

test('registry aliases cannot duplicate one native collection amount', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  f.state.collections.alias = structuredClone(f.state.collections[f.collected.signature]);
  const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
  const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.exactLamports.collectedLamports,'1000000000');
  assert.equal(totals.recordedCollections,1);
});

test('native program hash, network, router owner and exact collection amount are required', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  for (const change of [
    f => {f.expectedProgramDataSha256 = undefined;},
    f => {f.expectedProgramDataSha256 = '0'.repeat(64);},
    f => {f.accounts.get(f.programId).data = Buffer.from('different program');},
    f => {f.connection.getGenesisHash = async()=>SOLANA_GENESIS['mainnet-beta'];},
    f => {f.accounts.get(f.launch.creator).owner = PublicKey.default;},
    f => {f.state.collections[f.collected.signature].collectedLamports = '1000000001';},
  ]) {
    const f = await nativeFixture();
    change(f);
    const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
    const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
    assert.equal(totals.collectedLamports,null);
    assert.equal(totals.grossCreatorFees,null);
    assert.equal(totals.buybackAccrued,null);
  }
});

test('native allocation refuses altered launch directed shares', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  f.state.launches[f.mint].feeDistribution.creatorDirected.shares =
    {creatorWalletPercent:50, holderAirdropPercent:30, solClaimPercent:0};
  const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
  const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.collectedLamports,1000000000);
  assert.equal(totals.buybackAccrued,null);
  assert.equal(totals.settlements,null);
});

test('a native settlement before its collection cannot become fee allocation evidence', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  f.collected.transaction.slot = f.settled.transaction.slot + 1;
  const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
  const totals = analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet');
  assert.equal(totals.collectedLamports,1000000000);
  assert.equal(totals.buybackAccrued,null);
});

test('same-slot allocation needs finalized collection-before-settlement block order', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  f.settled.transaction.slot = f.collected.transaction.slot;
  for (const [order,expected] of [
    [[f.collected.signature,f.settled.signature],0.05],
    [[f.settled.signature,f.collected.signature],null],
    [[f.collected.signature],null],
  ]) {
    f.connection.getBlockSignatures = async()=>({signatures:order});
    const snapshot = await createV3ProductEvidenceReader({...f,cluster:'devnet'})();
    assert.equal(analyticsReceiptTotals(snapshot.state,snapshot.evidence,'devnet').buybackAccrued,expected);
  }
});

test('reader caps collection verification at 128 and refreshes facts after thirty seconds', async t => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture();
  const original = structuredClone(f.state.collections[f.collected.signature]);
  for (let index=1; index<=129; index++) {
    const signature = bs58.encode(Buffer.alloc(64,index));
    f.state.collections[signature] = {...original,signature};
  }
  let collectionReads = 0;
  const getTransaction = f.connection.getTransaction;
  f.connection.getTransaction = async signature => {
    if (signature !== f.launch.signature && signature !== f.settled.signature) collectionReads++;
    return getTransaction(signature);
  };
  t.mock.timers.enable({apis:['Date']});
  const read = createV3ProductEvidenceReader({...f,cluster:'devnet'});
  const [first, shared] = await Promise.all([read(),read()]);
  assert.equal(first,shared);
  assert.equal(first.evidence.coverage.checkedCollections,128);
  assert.equal(first.evidence.coverage.recordedCollections,130);
  assert.equal(collectionReads,128);
  assert.equal(analyticsReceiptTotals(first.state,first.evidence,'devnet').status,'partial');
  f.transactions.delete(f.collected.signature);
  assert.equal(await read(),first);
  t.mock.timers.tick(30_001);
  const second = await read();
  assert.notEqual(second,first);
  assert.equal(analyticsReceiptTotals(second.state,second.evidence,'devnet').collectedLamports,null);
  read.stop(); await read.drain();
});

test('reader drain joins a native policy sibling after a fail-fast router refusal', async () => {
  const {createV3ProductEvidenceReader} = await import('../server/v3-product-evidence.mjs');
  const f = await nativeFixture(), entered = Promise.withResolvers(), held = Promise.withResolvers();
  const policy = deriveMintPolicyV3(f.programId,f.mint).address.toBase58();
  const getAccountInfo = f.connection.getAccountInfo;
  f.connection.getAccountInfo = async address => {
    if (String(address) === f.launch.creator) throw new Error('Router read unavailable.');
    if (String(address) === policy) {entered.resolve(); return held.promise;}
    return getAccountInfo(address);
  };
  const read = createV3ProductEvidenceReader({...f,cluster:'devnet'});
  let completed = false;
  const pending = read().then(value=>{completed=true; return value;});
  await entered.promise;
  read.stop();
  let drained = false;
  const drain = read.drain().then(()=>{drained=true;});
  await new Promise(setImmediate);
  try {
    assert.equal(completed,false);
    assert.equal(drained,false);
  } finally {held.resolve(null); await pending; await drain;}
});

for (const kind of ['creator','referral']) test(`product metrics use retained native ${kind} payment facts`, async () => {
  const f = paymentHistoryV3Fixture(kind);
  const history = await createPaymentHistoryReader({...f.options,store:f.store})();
  const totals = analyticsReceiptTotals({},null,'devnet',history);
  assert.equal(totals.finalizedPaidLamports,12);
  assert.equal(totals.exactLamports.finalizedPaidLamports,'12');
  assert.equal(confirmedProductTotals({},null,'devnet',history).finalizedPayoutLamports,'12');
  history.payoutCoverage.verifiedTotalLamports = '999999';
  history.verifiedPayouts[0].amountLamports = 999999;
  assert.equal(analyticsReceiptTotals({},null,'devnet',history).finalizedPaidLamports,12);
  assert.equal(analyticsReceiptTotals({},null,'devnet',structuredClone(history)).finalizedPaidLamports,null);
});
