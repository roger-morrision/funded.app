import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction, clusterApiUrl } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { deriveFeeRouter } from '../fee-router.js';
import { buildTradeTransaction } from '../pump-trading.js';
import { buildFeeDistributionPolicy } from '../distribution-policy.js';
import { launchPolicyStatement } from '../launch-policy-auth.js';
import { metadataStatement } from '../devnet-metadata.js';
import { quoteAtomicReserveBuy } from '../launch-community-reserve.js';
import { submitPumpDevnetLaunch } from '../launch-flow.js';
import { newLaunchAgencySelection } from '../config/marketing-agency.js';

// Creates real Devnet transactions and a live claim obligation. Set X_TEST_HANDLE
// to the consenting X account that will receive the test claim.
const handle = String(process.env.X_TEST_HANDLE || '').trim();
assert.match(handle, /^@[A-Za-z0-9_]{1,15}$/, 'Set X_TEST_HANDLE to a valid recipient such as @example.');
const feeSplit = { creatorWalletPercent: Number(process.env.FEE_CREATOR ?? 0), holderAirdropPercent: Number(process.env.FEE_HOLDER ?? 0), solClaimPercent: Number(process.env.FEE_X ?? 80) };
if (feeSplit.creatorWalletPercent + feeSplit.holderAirdropPercent + feeSplit.solClaimPercent !== 80) throw new Error("Fee split must total 80.");
const existingMint = process.argv.find(arg => arg.startsWith('--settle-existing-mint='))?.slice(23);
const existingSignature = process.argv.find(arg => arg.startsWith('--settle-existing-signature='))?.slice(28);
assert.equal(Boolean(existingMint), Boolean(existingSignature), 'Pass both existing mint and collection signature to resume allocation.');
const appUrl = process.env.X_TEST_APP_URL || 'https://richpad.fun';
const localApiUrl = 'http://127.0.0.1:8788';
const cluster = process.env.VITE_SOLANA_CLUSTER || process.env.SOLANA_CLUSTER;
assert.equal(cluster, 'devnet', 'This script only creates Devnet transactions.');
assert.equal(String(process.env.VITE_ALLOW_MAINNET || 'false'), 'false', 'Mainnet must be disabled.');

const rpcUrl = process.env.SOLANA_RPC_URL || clusterApiUrl('devnet');
const connection = new Connection(rpcUrl, 'finalized');
const official = new Connection(clusterApiUrl('devnet'), 'finalized');
const programId = new PublicKey(process.env.FUNDED_FEE_ROUTER_PROGRAM_ID || process.env.VITE_FUNDED_FEE_ROUTER_PROGRAM_ID);
const feeOwner = new PublicKey(process.env.VITE_FUNDED_TRADE_FEE_OWNER || deriveFeeRouter(programId).address);
const durableCreator = process.env.X_TEST_QA_CREATOR_PAYER === 'true';
let payer = Keypair.generate();
let mint;
let qaFunder = null;
const evidence = { cluster: 'devnet', payer: payer.publicKey.toBase58(), mint: null, handle, signatures: {} };
let stage = 'preflight';

async function jsonRequest(base, path, { timeoutMs = 20_000, ...options } = {}) {
  const response = await fetch(`${base}${path}`, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${data.error || data.detail || 'unknown error'}`);
  return data;
}

async function allocateVerifiedCollection(mintAddress, signature, apiToken = null) {
  const token = apiToken || (await readFile('.secrets/funded-api-token', 'utf8')).trim();
  assert(token, 'Local keeper API token is unavailable.');
  const settlement = await jsonRequest(localApiUrl, '/api/settlements/claims', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ claimSignature: signature }),
  });
  assert.equal(settlement.claimSignature, signature);
  assert.equal(settlement.automaticRewards?.status, 'queued', 'X reward allocation was not queued.');
  const xAllocatedLamports = Math.round(Number(settlement.creatorDestinations?.solClaim) * 1_000_000_000);
  assert(Number.isSafeInteger(xAllocatedLamports) && xAllocatedLamports > 0, 'The verified collection has no X allocation.');
  const activity = await jsonRequest(appUrl, `/api/tokens/${mintAddress}/fee-activity`);
  assert(activity.collections?.some(row => row.signature === signature && Number(row.collectedLamports) > 0), 'The public collection does not match the reviewed signature.');
  const xReward = activity.overview?.receivers?.find(row => row.id === 'x');
  assert.equal(xReward?.recipient?.toLowerCase(), handle.toLowerCase());
  assert.equal(xReward?.allocatedLamports, String(xAllocatedLamports), 'The public payment page has not indexed the X allocation.');
  return { xAllocatedLamports, xPaidLamports: xReward.confirmedPaidLamports };
}

async function finalizedTransaction(instructions, signers) {
  const block = await connection.getLatestBlockhash('finalized');
  const transaction = new Transaction({ recentBlockhash: block.blockhash, feePayer: signers[0].publicKey }).add(...instructions);
  transaction.sign(...signers);
  evidence.pendingSignature = bs58.encode(transaction.signature);
  const signature = await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false });
  const confirmation = await connection.confirmTransaction({ signature, blockhash: block.blockhash, lastValidBlockHeight: block.lastValidBlockHeight }, 'finalized');
  assert.equal(confirmation.value.err, null, `Devnet transaction failed: ${signature}`);
  const status = await connection.getSignatureStatus(signature, { searchTransactionHistory: true });
  assert.equal(status.value?.confirmationStatus, 'finalized', `Devnet transaction is not finalized: ${signature}`);
  assert.equal(status.value?.err, null, `Devnet transaction finalized with an error: ${signature}`);
  delete evidence.pendingSignature;
  return signature;
}

if (existingMint) {
  assert.equal(await connection.getGenesisHash(), await official.getGenesisHash(), 'RPC does not point to Solana Devnet.');
  const mintAddress = new PublicKey(existingMint).toBase58();
  assert.match(existingSignature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/, 'Pass a Solana collection signature.');
  const allocation = await allocateVerifiedCollection(mintAddress, existingSignature);
  console.log(JSON.stringify({ status:'allocation-verified', cluster, mint:mintAddress, handle,
    collectionSignature:existingSignature, ...allocation }));
  process.exit(0);
}

try {
  assert.equal(await connection.getGenesisHash(), await official.getGenesisHash(), 'RPC does not point to Solana Devnet.');
  if (durableCreator) {
    const manifest = JSON.parse(await readFile('.secrets/devnet-qa-wallets-20260930/public.json', 'utf8'));
    const encoded = (await readFile('.secrets/solana-devnet-creator-secret-key', 'utf8')).trim();
    payer = Keypair.fromSecretKey(bs58.decode(encoded));
    assert.equal(payer.publicKey.toBase58(), manifest.find(row => row.role === 'creator' && row.cluster === 'devnet')?.address,
      'The creator signer must match its dedicated Devnet QA manifest.');
    evidence.payer = payer.publicKey.toBase58();
    evidence.creatorSigner = 'dedicated-devnet-qa-creator';
  }
  const readiness = await jsonRequest(appUrl, '/api/x-fee/status');
  assert.equal(readiness.ready, true, `X fee route is not ready: ${readiness.reasons?.join(', ')}`);
  const xUser = await jsonRequest(appUrl, `/api/x/resolve?handle=${encodeURIComponent(handle)}`);
  assert.equal(xUser.handle?.toLowerCase(), handle.toLowerCase());
  assert.match(String(xUser.id), /^\d{1,24}$/);
  const reserveConfig = await jsonRequest(localApiUrl, '/api/launch-reserve-config');
  assert.equal(reserveConfig.cluster, 'devnet');
  assert.equal(reserveConfig.programId, programId.toBase58());
  const reserveTable = (await connection.getAddressLookupTable(new PublicKey(reserveConfig.lookupTable), { commitment:'finalized' })).value;
  assert(reserveTable?.isActive(), 'Atomic community reserve lookup table is unavailable.');
  const reserveQuote = await quoteAtomicReserveBuy({ connection, supply:1_000_000_000, decimals:6,
    reserveTokens:30_000_000, developerBaseUnits:0n });
  assert(reserveQuote.maxSolAmountLamports <= 100_000_000n, 'Community reserve buy exceeds the test budget.');
  evidence.reserveMaxSol = Number(reserveQuote.maxSolAmountLamports) / 1_000_000_000;

  stage = 'faucet';
  if (durableCreator) {
    const sourceBalance = await connection.getBalance(payer.publicKey, 'finalized');
    assert(sourceBalance >= 1_250_000_000, 'Keep at least 1 Devnet SOL in the dedicated QA creator wallet.');
    evidence.fundingSource = 'dedicated-devnet-qa-creator';
  } else if (process.env.X_TEST_QA_FUNDING === 'true') {
    const manifest = JSON.parse(await readFile('.secrets/devnet-qa-wallets-20260930/public.json', 'utf8'));
    const fundingRole = process.env.X_TEST_QA_FUNDING_ROLE || 'creator';
    assert(['creator', 'referrer'].includes(fundingRole), 'Choose a dedicated Devnet QA creator or referrer funding source.');
    const encoded = fundingRole === 'creator'
      ? (await readFile('.secrets/solana-devnet-creator-secret-key', 'utf8')).trim()
      : String(process.env.SOLANA_DEVNET_REFERRER_SECRET_KEY || '').trim();
    assert(encoded, 'The selected Devnet QA funding signer is unavailable.');
    qaFunder = Keypair.fromSecretKey(bs58.decode(encoded));
    assert.equal(qaFunder.publicKey.toBase58(), manifest.find(row => row.role === fundingRole && row.cluster === 'devnet')?.address,
      'The funding signer must match its dedicated Devnet QA manifest.');
    const sourceBalance = await connection.getBalance(qaFunder.publicKey, 'finalized');
    assert(sourceBalance >= 1_250_000_000, 'Keep at least 1 Devnet SOL in the QA source after funding.');
    assert.equal(await connection.getBalance(payer.publicKey, 'finalized'), 0);
    evidence.fundingSource = `qa-devnet-${fundingRole}`;
    evidence.signatures.funding = await finalizedTransaction([
      SystemProgram.transfer({ fromPubkey: qaFunder.publicKey, toPubkey: payer.publicKey, lamports: 250_000_000 }),
    ], [qaFunder]);
  } else {
    // At most one faucet attempt per endpoint. Never load or persist an existing wallet key.
    let airdrop;
    let faucetConnection = connection;
    try {
      airdrop = await connection.requestAirdrop(payer.publicKey, 250_000_000);
      evidence.faucet = 'configured-devnet-rpc';
    } catch (error) {
      if (rpcUrl === clusterApiUrl('devnet') || !/rate limit|faucet|403|429|500|502|503|504|internal server error/i.test(String(error.message || error))) throw error;
      faucetConnection = official;
      airdrop = await official.requestAirdrop(payer.publicKey, 250_000_000);
      evidence.faucet = 'public-devnet-rpc';
    }
    evidence.signatures.airdrop = airdrop;
    const airdropStatus = await faucetConnection.confirmTransaction(airdrop, 'finalized');
    assert.equal(airdropStatus.value.err, null, 'Devnet faucet transaction failed.');
  }
  const fundedBalance = await connection.getBalance(payer.publicKey, 'finalized');
  assert(fundedBalance >= 200_000_000, 'Ephemeral payer has insufficient finalized Devnet SOL.');
  evidence.faucetBalanceLamports = fundedBalance;

  stage = 'launch-quote';
  const liveV3Body = await jsonRequest(appUrl, '/api/v3-launch-config');
  const liveV3 = liveV3Body.data ?? liveV3Body;
  assert.equal(liveV3.ready, true, 'Live V3 launch config is not ready.');
  const v3FeeRouter = { programId: liveV3.programId, initialAuthority: liveV3.initialAuthority, split: liveV3.protocolSplit,
    ...(liveV3.agency ? { agency: { ...liveV3.agency, selectedAgents: newLaunchAgencySelection({ promotion: false }) } } : {}) };
  const serviceFees = await jsonRequest(appUrl, '/api/service-fees');
  const quoteBody = await jsonRequest(appUrl, '/api/launch-service-quote', { method: 'POST',
    headers: { 'content-type': 'application/json', origin: appUrl }, body: JSON.stringify({ payer: payer.publicKey.toBase58(), expectedHash: serviceFees.hash }) });
  const launchServiceQuote = quoteBody.data ?? quoteBody;
  assert(launchServiceQuote?.id, 'Launch service fee quote is unavailable.');

  stage = 'create-pump-coin';
  const name =`Funded X Claim QA ${Date.now().toString(36).slice(-6)}`;
  const symbol = `FX${Date.now().toString(36).slice(-4).toUpperCase()}`;
  const launch = await submitPumpDevnetLaunch({
    connection, payer:payer.publicKey,
    provider:{ signTransaction:async transaction => {
      if (transaction instanceof VersionedTransaction) transaction.sign([payer]);
      else transaction.partialSign(payer);
      return transaction;
    } },
    input:{ name, symbol, supply:1_000_000_000, decimals:6, initialBuyPercent:0,
      reserveTokens:30_000_000, maxInitialBuyLamports:reserveQuote.maxSolAmountLamports,
      developerLockSeconds:43200, feeShares:{ ...feeSplit, xRecipient:handle } },
    feeRouterAddress:deriveFeeRouter(programId).address.toBase58(), feeRouterProgramId:programId,
    useMintRouter:true, v3FeeRouter, launchServiceQuote, reserveConfig,
    prepareMetadata:async ({ mint:mintAddress }) => {
      evidence.mint = mintAddress;
      const record = { mint:mintAddress, creatorWallet:payer.publicKey.toBase58(), name, symbol,
        description:'Devnet X claim test token. No monetary value.', tagline:'X claim QA',
        roadmap:'', website:'', x:'', telegram:'', discord:'', imageSha256:'' };
      const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)), payer.secretKey));
      const saved = await jsonRequest(localApiUrl, '/api/devnet-metadata', { method:'POST', timeoutMs:90_000,
        headers:{ 'content-type':'application/json', origin:appUrl },
        body:JSON.stringify({ ...record, imageBase64:'', imageType:'', signature }) });
      assert.match(saved.uri, /^https:\/\//, 'Signed token metadata URI is unavailable.');
      const published = await fetch(saved.uri, { signal:AbortSignal.timeout(15_000) });
      assert.equal(published.status, 200, 'Signed token metadata is not publicly readable.');
      return saved.uri;
    },
    onJournal:event => {
      if (event.signature && event.step === 'launch') evidence.signatures.launch = event.signature;
      if (event.signature && event.step === 'initialize-mint-router') evidence.signatures.initialize = event.signature;
      if (event.state === 'broadcasting') evidence.pendingSignature = event.signature;
      if (event.state === 'confirmed') delete evidence.pendingSignature;
    },
  });
  mint = launch.mint.publicKey;
  const router = launch.feeRouter;
  evidence.mint = mint.toBase58();
  evidence.router = router.toBase58();
  evidence.signatures.launch = launch.signature;
  assert.equal(launch.reserveReceipt?.atomic, true);
  assert.equal(launch.reserveReceipt?.fundedTokens, 30_000_000);
  evidence.name = name;

  stage = 'register-signed-policy';
  const feeDistribution = buildFeeDistributionPolicy({
    ...feeSplit,
    xRecipient: handle, feeRouterAddress: router.toBase58(),
  }, { fundedSplit: liveV3.protocolSplit });
  const policy = {
    mint: mint.toBase58(), chain: 'solana', cluster: 'devnet', launchpad: 'pump',
    signature: evidence.signatures.launch, creatorWallet: payer.publicKey.toBase58(),
    communityAllocation: 3, xUserId: String(xUser.id), feeDistribution,
    pumpFeeRoute: { router: router.toBase58(), scope: 'per-mint-v3', programId: liveV3.programId,
      initialAuthority: liveV3.initialAuthority, protocolSplit: liveV3.protocolSplit, transaction: evidence.signatures.launch },
    ...(liveV3.agency ? { marketingAgency: { version: liveV3.agency.version, configRevision: String(liveV3.agency.configRevision),
      selectedAgents: newLaunchAgencySelection({ promotion: false }) } } : {}),
    launchServiceFee: { quoteId: launchServiceQuote.id, policyHash: launchServiceQuote.policyHash,
      amountLamports: launchServiceQuote.amountLamports, recipient: launchServiceQuote.recipient },
    creatorLaunchBurn: null,
  };
  policy.policySignature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(launchPolicyStatement(policy)), payer.secretKey));
  const registered = await jsonRequest(localApiUrl, '/api/launches', {
    method: 'POST', timeoutMs: 180_000, headers: { 'content-type': 'application/json' }, body: JSON.stringify(policy),
  });
  assert.equal(registered.onchainVerified, true);
  if (feeSplit.solClaimPercent > 0) assert.equal(registered.xUserId, String(xUser.id));
  assert.equal(registered.pumpFeeRoute.scope, 'per-mint-v3');
  assert.equal(registered.communityReserve?.verified, true);
  assert.equal(registered.communityReserve?.fundedTokens, '30000000');
  evidence.registered = true;

  stage = 'buy-and-accrue-fees';
  const trade = await buildTradeTransaction({ connection, side: 'buy', mint, user: payer.publicKey, amount: 0.05, slippagePercent: 3, feeOwner });
  evidence.signatures.buy = await finalizedTransaction(trade.instructions, [payer]);
  const tokenAccounts = await connection.getParsedTokenAccountsByOwner(payer.publicKey, { mint }, 'finalized');
  assert(tokenAccounts.value.some(row => BigInt(row.account.data.parsed.info.tokenAmount.amount) > 0n), 'Finalized trade produced no token balance.');

  stage = 'collect-creator-fees';
  const keeperToken = (await readFile('.secrets/funded-api-token', 'utf8')).trim();
  assert(keeperToken, 'Local keeper API token is unavailable.');
  const collected = await jsonRequest(localApiUrl, '/api/keeper/collect', {
    method: 'POST', timeoutMs: 240_000,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${keeperToken}` },
    body: JSON.stringify({ mint: mint.toBase58() }),
  });
  assert.equal(collected.status, 'collected', `Creator-fee collection did not produce fees: ${collected.status}`);
  assert.equal(collected.onchainVerified, true);
  assert(Number(collected.collectedLamports) > 0);
  evidence.signatures.collection = collected.signature;
  evidence.collectedLamports = collected.collectedLamports;
  const collectionStatus = await connection.getSignatureStatus(collected.signature, { searchTransactionHistory: true });
  assert.equal(collectionStatus.value?.err, null);
  assert.equal(collectionStatus.value?.confirmationStatus, 'finalized', 'Collection has not finalized.');
  const routerBalance = await connection.getBalance(router, 'finalized');
  evidence.routerBalanceLamports = routerBalance;
  assert(routerBalance > 0, 'Mint router has no finalized balance.');
  stage = 'allocate-verified-collection';
  if (feeSplit.solClaimPercent > 0) {
    const deadline = Date.now() + 600_000;
    let xRow = null;
    while (Date.now() < deadline) {
      const activity = await jsonRequest(appUrl, `/api/tokens/${mint.toBase58()}/fee-activity`);
      xRow = activity.overview?.receivers?.find(row => row.id === 'x' && Number(row.allocatedLamports) > 0);
      if (xRow) break;
      await new Promise(resolve => setTimeout(resolve, 20_000));
    }
    assert(xRow, 'The X allocation did not appear after automatic settlement.');
    evidence.xAllocatedLamports = xRow.allocatedLamports;
  }
  console.log(JSON.stringify({ status: 'claim-obligation-created', ...evidence }));
} catch (error) {
  console.error(JSON.stringify({ status: 'blocked', stage, error: String(error.message || error), ...evidence }));
  process.exitCode = 1;
} finally {
  if (qaFunder && !evidence.pendingSignature) {
    try {
      const remaining = await connection.getBalance(payer.publicKey, 'finalized');
      const rentReserve = await connection.getMinimumBalanceForRentExemption(0, 'finalized');
      if (remaining > rentReserve + 20_000) {
        const returnedLamports = remaining - rentReserve - 10_000;
        const signature = await finalizedTransaction([
          SystemProgram.transfer({ fromPubkey:payer.publicKey, toPubkey:qaFunder.publicKey, lamports:returnedLamports }),
        ], [payer]);
        console.log(JSON.stringify({ status:'qa-funds-returned', payer:payer.publicKey.toBase58(),
          source:qaFunder.publicKey.toBase58(), returnedLamports, signature }));
      }
    } catch (error) {
      console.error(JSON.stringify({ status:'qa-funds-return-blocked', payer:payer.publicKey.toBase58(),
        error:String(error.message || error), pendingSignature:evidence.pendingSignature || null }));
    }
  }
  // web3.js confirmation subscriptions can keep this one-shot QA process open.
  setTimeout(() => process.exit(process.exitCode || 0), 1000);
}
