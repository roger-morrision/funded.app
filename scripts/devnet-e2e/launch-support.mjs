import { VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {assertMetadataPublication} from '../../metadata-publication.js';

const unwrap = (r, what) => {
  if (!r.ok) throw new Error(`${what} failed with HTTP ${r.status}${r.data?.error ? `: ${String(r.data.error).slice(0, 200)}` : '.'}`);
  return r.data;
};

// Standard (no promotion burn) V3 launch plus signed registration, mirroring
// scripts/create-devnet-x-claim-obligation.mjs. The creator is a throwaway wallet.
export async function freshLaunch(ctx, flowId, { fundLamports = 250_000_000n, lockSeconds = 43_200, tag = flowId, developerBuySol = 0, promotion = null, beforeLaunch = null } = {}) {
  const [{ submitPumpDevnetLaunch }, { deriveFeeRouter }, { buildFeeDistributionPolicy }, { launchPolicyStatement },
    { metadataStatement }, { quoteAtomicReserveBuy }, { newLaunchAgencySelection }, { getInitialBuyQuote }] = await Promise.all([
    import('../../launch-flow.js'), import('../../fee-router.js'), import('../../distribution-policy.js'),
    import('../../launch-policy-auth.js'), import('../../devnet-metadata.js'), import('../../launch-community-reserve.js'),
    import('../../config/marketing-agency.js'), import('../../launch-flow.js')]);
  const { api, wallets, chain } = ctx;
  const payer = wallets.create(`creator-${flowId}`);
  await wallets.fund(flowId, `creator-${flowId}`, fundLamports);
  if (beforeLaunch) await beforeLaunch({ payer });
  const v3Body = unwrap(await api.get('/api/v3-launch-config'), 'V3 launch config');
  if (v3Body.ready !== true) throw new Error('Live V3 launch config is not ready.');
  const v3FeeRouter = { programId: v3Body.programId, initialAuthority: v3Body.initialAuthority, split: v3Body.protocolSplit,
    ...(v3Body.agency ? { agency: { ...v3Body.agency, selectedAgents: newLaunchAgencySelection({ promotion: Boolean(promotion) }) } } : {}) };
  const reserveConfig = unwrap(await api.get('/api/launch-reserve-config'), 'Reserve config');
  const fees = unwrap(await api.get('/api/service-fees'), 'Service fees');
  const quote = unwrap(await api.post('/api/launch-service-quote', { payer: payer.publicKey.toBase58(), expectedHash: fees.hash }), 'Launch service quote');
  // Paid tier: quote the RICH burn for this creator, then move exactly that much RICH to it
  // (promotion.fund supplies the tokens). The burn itself is sent by the launch flow.
  let launchBurn = null;
  if (promotion) {
    const tierQuote = unwrap(await api.post('/api/launch-tier-quote', { tier: promotion.tier, payer: payer.publicKey.toBase58() }), 'Launch tier quote');
    await promotion.fund({ payer, tierQuote });
    launchBurn = { tier: tierQuote.tier, amountTokens: tierQuote.amountTokens, fundedMint: tierQuote.fundedMint,
      quoteId: tierQuote.id, quoteExpiresAt: tierQuote.expiresAt };
  }
  // A developer buy is what creates the developer token lock; without one no lock exists.
  const buyInput = { name: 'E2E quote', symbol: 'EQUOTE', supply: 1_000_000_000, decimals: 6, reserveTokens: 30_000_000, initialBuySol: developerBuySol };
  const developerBaseUnits = developerBuySol > 0
    ? (await getInitialBuyQuote({ connection: chain.connection, input: buyInput })).amountBaseUnits : 0n;
  const reserveQuote = await quoteAtomicReserveBuy({ connection: chain.connection, supply: 1_000_000_000, decimals: 6,
    reserveTokens: 30_000_000, developerBaseUnits });
  if (reserveQuote.maxSolAmountLamports > 100_000_000n + BigInt(Math.ceil(developerBuySol * 1.1e9))) throw new Error('Community reserve buy exceeds the test budget.');
  const suffix = Date.now().toString(36);
  const name = `E2E ${tag} ${suffix.slice(-5)}`;
  const symbol = `E${suffix.slice(-5).toUpperCase()}`;
  const feeSplit = { creatorWalletPercent: 50, holderAirdropPercent: 30, solClaimPercent: 0 };
  const programId = v3Body.programId;
  const journal = {};
  const launch = await submitPumpDevnetLaunch({
    connection: chain.connection, payer: payer.publicKey,
    provider: { signTransaction: async tx => { if (tx instanceof VersionedTransaction) tx.sign([payer]); else tx.partialSign(payer); return tx; } },
    input: { name, symbol, supply: 1_000_000_000, decimals: 6, initialBuyPercent: 0, initialBuySol: developerBuySol, reserveTokens: 30_000_000,
      maxInitialBuyLamports: reserveQuote.maxSolAmountLamports, developerLockSeconds: lockSeconds, feeShares: { ...feeSplit } },
    feeRouterAddress: deriveFeeRouter(programId).address.toBase58(), feeRouterProgramId: programId,
    useMintRouter: true, v3FeeRouter, launchBurn, launchServiceQuote: quote, reserveConfig,
    prepareMetadata: async ({ mint }) => {
      const record = { mint, creatorWallet: payer.publicKey.toBase58(), name, symbol, description: 'Devnet e2e fixture. No value.',
        tagline: 'e2e', roadmap: '', website: '', x: '', telegram: '', discord: '', imageSha256: '' };
      const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)), payer.secretKey));
      const saved = unwrap(await api.post('/api/devnet-metadata', { ...record, imageBase64: '', imageType: '', signature }, { timeout: 90_000 }), 'Metadata');
      assertMetadataPublication(saved,saved.uri,Date.now(),'devnet');
      if(!Number.isFinite(Date.parse(saved.symbolReservationExpiresAt)))throw new Error('Metadata ticker lease is unavailable.');
      return {uri:saved.uri,symbolReservationExpiresAt:saved.symbolReservationExpiresAt};
    },
    onJournal: event => { if (event.signature) journal[event.step || event.state] = event.signature; },
  });
  const mint = launch.mint.publicKey;
  const router = launch.feeRouter;
  const feeDistribution = buildFeeDistributionPolicy({ ...feeSplit, feeRouterAddress: router.toBase58() }, { fundedSplit: v3Body.protocolSplit });
  const policy = { mint: mint.toBase58(), chain: 'solana', cluster: 'devnet', launchpad: 'pump', signature: launch.signature,
    creatorWallet: payer.publicKey.toBase58(), communityAllocation: 3, feeDistribution,
    pumpFeeRoute: { router: router.toBase58(), scope: 'per-mint-v3', programId, initialAuthority: v3Body.initialAuthority,
      protocolSplit: v3Body.protocolSplit, transaction: launch.signature },
    ...(v3Body.agency ? { marketingAgency: { version: v3Body.agency.version, configRevision: String(v3Body.agency.configRevision),
      selectedAgents: newLaunchAgencySelection({ promotion: Boolean(promotion) }) } } : {}),
    launchServiceFee: { quoteId: quote.id, policyHash: quote.policyHash, amountLamports: quote.amountLamports, recipient: quote.recipient },
    creatorLaunchBurn: launchBurn ? { tier: launchBurn.tier, amountTokens: launchBurn.amountTokens, fundedMint: launchBurn.fundedMint,
      quoteId: launchBurn.quoteId, receipt: launch.launchBurnReceipt } : null, ...(developerBaseUnits > 0n ? { developerLockSeconds: lockSeconds } : {}) };
  policy.policySignature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(launchPolicyStatement(policy)), payer.secretKey));
  const registered = unwrap(await api.post('/api/launches', policy, { timeout: 180_000 }), 'Launch registration');
  return { mint: mint.toBase58(), router: router.toBase58(), creator: payer.publicKey.toBase58(), signature: launch.signature,
    journal, registered, lockSeconds, launchBurn, launchBurnReceipt: launch.launchBurnReceipt || null, developerBaseUnits: String(developerBaseUnits), launchedAt: new Date().toISOString() };
}
