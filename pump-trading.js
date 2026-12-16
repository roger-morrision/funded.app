import BN from 'bn.js';
import { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount, getSellSolAmountFromTokenAmount } from '@pump-fun/pump-sdk';
import { OnlinePumpAmmSdk, PUMP_AMM_PROGRAM_ID, PUMP_AMM_SDK, buyQuoteInput, canonicalPumpPoolPda, poolPda, sellBaseInput } from '@pump-fun/pump-swap-sdk';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from '@solana/spl-token';
import bs58 from 'bs58';
import {inspectPhantomTradeTransaction} from './phantom-mobile-crypto.js';
import {waitForSignatureConfirmation} from './funded-burn.js';
import { describeTradeQuote } from './trade-quote-display.js';
import { readPoolDisplayState } from './pool-display-state.js';
import {preparePacketSafeTrade} from './trade-account-setup.js';

const LAMPORTS_PER_SOL = 1_000_000_000;

export const DEFAULT_TRADE_FEE_BPS = 100;

export function buildTradeFeePolicy({ feeOwner, feeBps = DEFAULT_TRADE_FEE_BPS } = {}) {
  const owner = String(feeOwner || '').trim();
  const bps = Number(feeBps);
  if (!owner) return { enabled: false, feeOwner: null, feeBps: bps, reason: 'fee-owner-not-configured' };
  if (!Number.isInteger(bps) || bps < 0 || bps > 500) throw new Error('Trade fee must be an integer from 0 to 500 bps.');
  return { enabled: bps > 0, feeOwner: requireMint(owner).toBase58(), feeBps: bps, percent: bps / 100 };
}

export function assertTradeConfirmed(confirmation) {
  if (!confirmation?.value || confirmation.value.err) throw new Error(`Trade did not confirm successfully${confirmation?.value?.err ? `: ${JSON.stringify(confirmation.value.err)}` : '.'}`);
}

export function assertPositiveQuoteAmount(amount, outputSymbol) {
  if (!amount || amount.lte(new BN(0))) throw new Error(`The quote has no ${outputSymbol} output for this amount. Increase the amount.`);
}

export { describeTradeQuote, estimateBuyTokenAmountFromSnapshot } from './trade-quote-display.js';

function calculateTradeFee(lamports, feePolicy) {
  const fee = (BigInt(lamports.toString()) * BigInt(feePolicy.feeBps) + 9_999n) / 10_000n;
  if (fee > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Trade fee is too large to transfer safely.');
  return Number(fee);
}

function tradeUnits(amount, decimals) {
  const units = Math.round(Number(amount) * (10 ** decimals));
  if (!Number.isSafeInteger(units) || units <= 0) throw new Error('Trade amount is too small or too large for safe precision.');
  return new BN(units);
}

function requireMint(mint) {
  return mint instanceof PublicKey ? mint : new PublicKey(String(mint || '').trim());
}

const quoteSymbolForMint = mint => ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'].includes(mint.toBase58())
  ? 'USDC' : mint.equals(NATIVE_MINT) ? 'SOL' : `${mint.toBase58().slice(0, 4)}…`;

export async function appendTradeAppFee(instructions, { userKey, mint, side, feePolicy, quoteMint, quoteTokenProgram, quoteDecimals, gross, poolAddress = null, tradeReferralQuoteProvider = null }) {
  const feeLamports = calculateTradeFee(gross, feePolicy);
  let destinations=[{recipient:feePolicy.feeOwner,amountRaw:String(feeLamports)}];
  if(tradeReferralQuoteProvider){
    const quote=await tradeReferralQuoteProvider({trader:userKey.toBase58(),mint:mint.toBase58(),side,quoteMint:quoteMint.toBase58(),quoteDecimals,
      quoteAmountRaw:gross.toString(),feeRaw:String(feeLamports),...(poolAddress?{poolAddress}:{})});
    if(!quote||quote.trader!==userKey.toBase58()||quote.mint!==mint.toBase58()||quote.side!==side||quote.quoteMint!==quoteMint.toBase58()
      ||quote.quoteDecimals!==quoteDecimals||quote.feeRaw!==String(feeLamports)||quote.treasury!==feePolicy.feeOwner
      ||!/^(0|[1-9]\d*)$/.test(quote.treasuryRaw)||!/^(0|[1-9]\d*)$/.test(quote.referralRaw)
      ||BigInt(quote.treasuryRaw)+BigInt(quote.referralRaw)!==BigInt(feeLamports)||Date.parse(quote.expiresAt)<=Date.now())
      throw new Error('Trading-fee referral quote does not match this trade.');
    feePolicy.tradeReferralQuote=quote;
    destinations=[{recipient:quote.treasury,amountRaw:quote.treasuryRaw},{recipient:quote.referralVault,amountRaw:quote.referralRaw}];
  }
  for(const destination of destinations){
    if(BigInt(destination.amountRaw)===0n)continue;
    const owner = new PublicKey(destination.recipient);
    if (quoteMint.equals(NATIVE_MINT)) {
      instructions.push(SystemProgram.transfer({ fromPubkey:userKey, toPubkey:owner, lamports:BigInt(destination.amountRaw) }));
      continue;
    }
    const source = getAssociatedTokenAddressSync(quoteMint, userKey, false, quoteTokenProgram);
    const recipient = getAssociatedTokenAddressSync(quoteMint, owner, false, quoteTokenProgram);
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(userKey, source, userKey, quoteMint, quoteTokenProgram));
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(userKey, recipient, owner, quoteMint, quoteTokenProgram));
    instructions.push(createTransferCheckedInstruction(source, quoteMint, recipient, userKey,
      BigInt(destination.amountRaw), quoteDecimals, [], quoteTokenProgram));
  }
  if(feePolicy.tradeReferralQuote)instructions.push(new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    keys:[{pubkey:userKey,isSigner:true,isWritable:false}],data:Buffer.from(`app-trade-referrals:${feePolicy.tradeReferralQuote.id}`)}));
  return feeLamports;
}

function bnToNumber(value, decimals = 9) {
  return Number(value?.toString?.() || 0) / (10 ** decimals);
}

function poolQuoteArgs(state) {
  return {
    baseReserve: state.poolBaseAmount,
    quoteReserve: state.poolQuoteAmount,
    virtualQuoteReserves: state.pool.virtualQuoteReserves,
    globalConfig: state.globalConfig,
    feeConfig: state.feeConfig,
    baseMint: state.baseMint,
    baseMintAccount: state.baseMintAccount,
    coinCreator: state.pool.coinCreator,
    creator: state.pool.creator,
    quoteMint: state.pool.quoteMint,
    isMayhemMode: state.pool.isMayhemMode,
    creatorFeeBps: state.pool.creatorFeeBps,
  };
}

export function assertVerifiedQuotePoolIdentity(state,poolKey,mintKey,quoteMint){
  if(!state.poolAccountInfo?.owner.equals(PUMP_AMM_PROGRAM_ID)||!state.pool.baseMint.equals(mintKey)||!state.pool.quoteMint.equals(quoteMint)
    ||!poolPda(state.pool.index,state.pool.creator,mintKey,quoteMint).equals(poolKey))throw new Error('The PumpSwap pool identity is not verified.');
}
function assertVerifiedSolPool(state, poolKey, mintKey) {
  assertVerifiedQuotePoolIdentity(state,poolKey,mintKey,NATIVE_MINT);
  if (state.poolBaseAmount.lte(new BN(0)) || state.poolQuoteAmount.lte(new BN(0))) throw new Error('A verified SOL-quoted PumpSwap pool is unavailable.');
}

function assertVerifiedQuotePool(state, poolKey, mintKey, quoteMint) {
  assertVerifiedQuotePoolIdentity(state,poolKey,mintKey,quoteMint);
  if (state.poolBaseAmount.lte(new BN(0)) || state.poolQuoteAmount.lte(new BN(0)))
    throw new Error('A verified paired-token PumpSwap pool is unavailable.');
}

export async function fetchVerifiedPoolSnapshot({ connection, mint, poolAddress, trackRead = (_name, read) => read() }) {
  const mintKey = requireMint(mint), poolKey = requireMint(poolAddress);
  const [state, slot, mintAccount] = await Promise.all([
    trackRead('pump-pool-state', () => new OnlinePumpAmmSdk(connection).swapSolanaState(poolKey, SystemProgram.programId)),
    trackRead('pump-pool-slot', () => connection.getSlot('confirmed')),
    trackRead('pump-pool-mint', () => connection.getParsedAccountInfo(mintKey, 'confirmed')),
  ]);
  assertVerifiedSolPool(state, poolKey, mintKey);
  const tokenDecimals = Number(mintAccount.value?.data?.parsed?.info?.decimals);
  if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 18) throw new Error('Pool mint decimals could not be verified.');
  return formatGraduatedPoolSnapshot({ mint:mintKey, poolKey, state, tokenDecimals, slot });
}

// Public quote only: no wallet, instructions, signing or submission.
export async function fetchVerifiedPoolBuyQuote({ connection, mint, poolAddress, amount, slippagePercent = 1, feeOwner, feeBps }) {
  const mintKey = requireMint(mint), poolKey = requireMint(poolAddress);
  const feePolicy = buildTradeFeePolicy({ feeOwner, feeBps });
  if (!feePolicy.enabled) throw new Error('Trading is disabled until app fees are verified.');
  const slippage = Number(slippagePercent);
  if (!Number.isFinite(slippage) || slippage < 0.1 || slippage > 5) throw new Error('Invalid pool slippage.');
  const [pool, mintAccount] = await Promise.all([
    new OnlinePumpAmmSdk(connection).swapSolanaState(poolKey, SystemProgram.programId),
    connection.getParsedAccountInfo(mintKey, 'confirmed'),
  ]);
  assertVerifiedSolPool(pool, poolKey, mintKey);
  const tokenDecimals = Number(mintAccount.value?.data?.parsed?.info?.decimals);
  if (!mintAccount.value || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(id => mintAccount.value.owner.equals(id))
    || !Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 18) throw new Error('The configured token mint is not verified.');
  const solAmount = tradeUnits(amount, 9);
  const quoted = buyQuoteInput({ ...poolQuoteArgs(pool), quote:solAmount, slippage });
  assertPositiveQuoteAmount(quoted.base, 'token');
  return { route:'verified-pool', side:'buy', mint:mintKey, inputAmount:Number(amount), slippagePercent:slippage,
    quoteAmount:solAmount, maximumInputAmount:quoted.maxQuote, outputAmount:quoted.base, minimumOutputAmount:quoted.base,
    tokenDecimals, feeLamports:calculateTradeFee(solAmount, feePolicy), feePolicy, pool:poolKey.toBase58() };
}

async function buildGraduatedTrade({ connection, side, mintKey, userKey, amount, slippage, tokenDecimals, feePolicy, snapshot, tradeReferralQuoteProvider = null, poolAddress = null,
  quoteMint = NATIVE_MINT, quoteDecimals = 9, quoteTokenProgram = TOKEN_PROGRAM_ID }) {
  const poolKey = poolAddress ? requireMint(poolAddress) : canonicalPumpPoolPda(mintKey, quoteMint);
  const pool = await new OnlinePumpAmmSdk(connection).swapSolanaState(poolKey, userKey);
  if (quoteMint.equals(NATIVE_MINT)) assertVerifiedSolPool(pool, poolKey, mintKey);
  else assertVerifiedQuotePool(pool, poolKey, mintKey, quoteMint);
  const args = poolQuoteArgs(pool);
  const route = poolAddress ? 'verified-pool' : 'graduated-pool';
  const quoteSymbol = quoteSymbolForMint(quoteMint);
  if (side === 'buy') {
    const solAmount = tradeUnits(amount, quoteDecimals);
    const quoted = buyQuoteInput({ ...args, quote: solAmount, slippage });
    if (quoted.base.lte(new BN(0))) throw new Error('The pool quote has no token output.');
    const instructions = await PUMP_AMM_SDK.buyQuoteInput(pool, solAmount, slippage);
    const feeLamports = await appendTradeAppFee(instructions, { userKey, mint:mintKey, side, tradeReferralQuoteProvider, poolAddress:poolKey.toBase58(),feePolicy, quoteMint, quoteTokenProgram, quoteDecimals, gross:solAmount });
    return { route, side, mint: mintKey, user: userKey, inputAmount: Number(amount), slippagePercent: slippage, instructions, quoteAmount: solAmount, maximumInputAmount: quoted.maxQuote, outputAmount: quoted.base, minimumOutputAmount: quoted.base, tokenDecimals, quoteMint:quoteMint.toBase58(), quoteDecimals, quoteSymbol, feeLamports, feePolicy, snapshot: { ...snapshot, ...(quoteMint.equals(NATIVE_MINT) ? {swapQuoteReservesSol:Number(pool.poolQuoteAmount.toString()) / LAMPORTS_PER_SOL} : {}) }, pool: poolKey.toBase58() };
  }
  const tokenAmount = tradeUnits(amount, tokenDecimals);
  const quoted = sellBaseInput({ ...args, base: tokenAmount, slippage });
  if (quoted.uiQuote.lte(new BN(0)) || quoted.minQuote.lte(new BN(0))) throw new Error(`The pool quote has no ${quoteSymbol} output.`);
  const instructions = await PUMP_AMM_SDK.sellBaseInput(pool, tokenAmount, slippage);
  const feeLamports = await appendTradeAppFee(instructions, { userKey, mint:mintKey, side, tradeReferralQuoteProvider, poolAddress:poolKey.toBase58(),feePolicy, quoteMint, quoteTokenProgram, quoteDecimals, gross:quoted.uiQuote });
  return { route, side, mint: mintKey, user: userKey, inputAmount: Number(amount), slippagePercent: slippage, instructions, quoteAmount: quoted.uiQuote, outputAmount: quoted.uiQuote, minimumOutputAmount: quoted.minQuote, tokenDecimals, quoteMint:quoteMint.toBase58(), quoteDecimals, quoteSymbol, feeLamports, feePolicy, snapshot, pool: poolKey.toBase58() };
}

export async function buildVerifiedPoolTradeTransaction({ connection, side, mint, user, amount, slippagePercent = 1, feeOwner, feeBps = DEFAULT_TRADE_FEE_BPS, poolAddress, tradeReferralQuoteProvider = null }) {
  const mintKey = requireMint(mint), userKey = requireMint(user), poolKey = requireMint(poolAddress);
  const slippage = Number(slippagePercent);
  if (!['buy', 'sell'].includes(side)) throw new Error('Trade side must be buy or sell.');
  if (!Number.isFinite(slippage) || slippage < 0.1 || slippage > 5) throw new Error('Pool slippage must be between 0.1% and 5%.');
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) throw new Error('Trade amount must be positive.');
  const feePolicy = buildTradeFeePolicy({ feeOwner, feeBps });
  if (!feePolicy.enabled) throw new Error('Trading is disabled until the app owner fee wallet is configured.');
  const mintAccount = await connection.getParsedAccountInfo(mintKey, 'confirmed');
  if (!mintAccount.value || (!mintAccount.value.owner.equals(TOKEN_PROGRAM_ID) && !mintAccount.value.owner.equals(TOKEN_2022_PROGRAM_ID))) throw new Error('The configured token mint is not verified.');
  const tokenDecimals = Number(mintAccount.value.data?.parsed?.info?.decimals);
  if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 18) throw new Error('Token decimals could not be verified.');
  return buildGraduatedTrade({ connection, side, mintKey, userKey, amount, slippage, tokenDecimals, feePolicy, tradeReferralQuoteProvider, poolAddress:poolKey });
}

export function formatBondingCurveSnapshot({ mint, bondingCurve, slot = null, observedAt = new Date().toISOString(), initialRealTokenReserves = null }) {
  if (!bondingCurve) throw new Error('Bonding curve data is unavailable.');
  const virtualToken = bnToNumber(bondingCurve.virtualTokenReserves, 6);
  const virtualQuote = bnToNumber(bondingCurve.virtualQuoteReserves, 9);
  const realToken = bnToNumber(bondingCurve.realTokenReserves, 6);
  const realQuote = bnToNumber(bondingCurve.realQuoteReserves, 9);
  return {
    mint: requireMint(mint).toBase58(),
    complete: Boolean(bondingCurve.complete),
    tokenTotalSupplyBaseUnits: bondingCurve.tokenTotalSupply?.toString(10) ?? null,
    virtualTokenReserves: virtualToken,
    virtualQuoteReservesSol: virtualQuote,
    realTokenReserves: realToken,
    realQuoteReservesSol: realQuote,
    // Share of the curve's initial real tokens already sold (Pump global basis).
    // Without the global, keep the previous estimate rather than show nothing.
    progressPercent: initialRealTokenReserves != null && bnToNumber(initialRealTokenReserves, 6) > 0
      ? Math.max(0, Math.min(100, (1 - realToken / bnToNumber(initialRealTokenReserves, 6)) * 100))
      : virtualToken > 0 ? Math.max(0, Math.min(100, (1 - realToken / virtualToken) * 100)) : 0,
    creator: bondingCurve.creator?.toBase58?.() || String(bondingCurve.creator || ''),
    quoteMint: bondingCurve.quoteMint?.toBase58?.() || String(bondingCurve.quoteMint || ''),
    slot,
    observedAt,
  };
}

// Pump global initial real token reserves: the migration-progress basis. Read
// once per page; a failed read falls back to the earlier estimate.
let initialRealTokensRead = null;
function pumpInitialRealTokens(sdk) {
  initialRealTokensRead ||= sdk.fetchGlobal().then(global => global.initialRealTokenReserves).catch(() => { initialRealTokensRead = null; return null; });
  return initialRealTokensRead;
}

export async function fetchBondingCurveSnapshot({ connection, mint }) {
  const mintKey = requireMint(mint);
  const sdk = new OnlinePumpSdk(connection);
  const [bondingCurve, slot, initialRealTokenReserves] = await Promise.all([
    sdk.fetchBondingCurve(mintKey),
    connection.getSlot('confirmed'),
    pumpInitialRealTokens(sdk),
  ]);
  return formatBondingCurveSnapshot({ mint: mintKey, bondingCurve, slot, initialRealTokenReserves });
}

export function formatGraduatedPoolSnapshot({ mint, poolKey, state, tokenDecimals = 6,
  quoteDecimals = 9, slot = null, observedAt = new Date().toISOString() }) {
  if (!state?.pool || !state.poolBaseAmount || !state.poolQuoteAmount) throw new Error('PumpSwap pool data is unavailable.');
  const baseTokenReserves = bnToNumber(state.poolBaseAmount, tokenDecimals);
  const quoteReserves = bnToNumber(state.poolQuoteAmount, quoteDecimals);
  const virtualQuoteReserves = bnToNumber(state.pool.virtualQuoteReserves, quoteDecimals);
  const effectiveQuoteReserves = quoteReserves + virtualQuoteReserves;
  const solQuote = state.pool.quoteMint.equals(NATIVE_MINT);
  return {
    mint: requireMint(mint).toBase58(),
    pool: requireMint(poolKey).toBase58(),
    poolBaseTokenAccount: state.pool.poolBaseTokenAccount?.toBase58?.() || String(state.pool.poolBaseTokenAccount || ''),
    poolQuoteTokenAccount: state.pool.poolQuoteTokenAccount?.toBase58?.() || String(state.pool.poolQuoteTokenAccount || ''),
    baseTokenReserves,
    quoteMint:state.pool.quoteMint.toBase58(), quoteDecimals,
    quoteReserves, virtualQuoteReserves, effectiveQuoteReserves,
    spotPriceQuote:baseTokenReserves > 0 ? effectiveQuoteReserves / baseTokenReserves : NaN,
    quoteReservesSol:solQuote ? quoteReserves : NaN,
    virtualQuoteReservesSol:solQuote ? virtualQuoteReserves : NaN,
    effectiveQuoteReservesSol:solQuote ? effectiveQuoteReserves : NaN,
    spotPriceSol:solQuote && baseTokenReserves > 0 ? effectiveQuoteReserves / baseTokenReserves : NaN,
    creator: state.pool.creator?.toBase58?.() || String(state.pool.creator || ''),
    coinCreator: state.pool.coinCreator?.toBase58?.() || String(state.pool.coinCreator || ''),
    slot,
    observedAt,
  };
}

export async function fetchGraduatedPoolSnapshot({ connection, mint, tokenDecimals = 6 }) {
  const mintKey = requireMint(mint);
  const poolKey = canonicalPumpPoolPda(mintKey, NATIVE_MINT);
  const {state,slot,tokenDecimals:verifiedDecimals} = await readPoolDisplayState({connection,mintKey,poolKey});
  if (tokenDecimals !== verifiedDecimals) throw new Error('Pool token decimals changed during verification.');
  return formatGraduatedPoolSnapshot({ mint: mintKey, poolKey, state, tokenDecimals, slot });
}

export async function buildTradeTransaction({ connection, side, mint, user, amount, slippagePercent = 1, feeOwner, feeBps = DEFAULT_TRADE_FEE_BPS, tradeReferralQuoteProvider = null }) {
  const mintKey = requireMint(mint);
  const userKey = user instanceof PublicKey ? user : new PublicKey(String(user || '').trim());
  const slippage = Number(slippagePercent);
  if (!['buy', 'sell'].includes(side)) throw new Error('Trade side must be buy or sell.');
  if (!Number.isFinite(slippage) || slippage < 0.1 || slippage > 10) throw new Error('Slippage must be between 0.1% and 10%.');
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) throw new Error('Trade amount must be positive.');
  const feePolicy = buildTradeFeePolicy({ feeOwner, feeBps });
  if (!feePolicy.enabled) throw new Error('Trading is disabled until the app owner fee wallet is configured.');

  const sdk = new OnlinePumpSdk(connection);
  const global = await sdk.fetchGlobal();
  const mintAccount = await connection.getParsedAccountInfo(mintKey, 'confirmed');
  const tokenProgram = mintAccount.value?.owner;
  if (!tokenProgram || (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID))) throw new Error('Token program could not be verified.');
  const tokenDecimals = Number(mintAccount.value?.data?.parsed?.info?.decimals);
  if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 18) throw new Error('Token decimals could not be verified.');
  const state = side === 'buy' ? await sdk.fetchBuyState(mintKey, userKey, tokenProgram) : await sdk.fetchSellState(mintKey, userKey, tokenProgram);
  const snapshot = formatBondingCurveSnapshot({ mint: mintKey, bondingCurve: state.bondingCurve });
  const tokenQuote = !state.quoteMint?.equals?.(NATIVE_MINT);
  let quoteDecimals = 9;
  if (tokenQuote) {
    const quoteAccount = await connection.getParsedAccountInfo(state.quoteMint, 'confirmed');
    if (!quoteAccount.value || !quoteAccount.value.owner.equals(state.quoteTokenProgram)
      || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(id => id.equals(state.quoteTokenProgram)))
      throw new Error('The paired quote mint or token program could not be verified.');
    quoteDecimals = Number(quoteAccount.value.data?.parsed?.info?.decimals);
    if (!Number.isInteger(quoteDecimals) || quoteDecimals < 0 || quoteDecimals > 12)
      throw new Error('The paired quote mint has unsupported decimals.');
  }
  const quoteMint = state.quoteMint.toBase58();
  const quoteSymbol = quoteSymbolForMint(state.quoteMint);
  if (state.bondingCurve.complete) return buildGraduatedTrade({ connection, side, mintKey, userKey, amount, slippage, tokenDecimals,
    feePolicy, tradeReferralQuoteProvider, snapshot, quoteMint:state.quoteMint, quoteDecimals, quoteTokenProgram:state.quoteTokenProgram });
  const feeConfig=await sdk.fetchFeeConfig();
  const mintSupply=new BN(String(mintAccount.value.data.parsed.info.supply));
  const curveQuote={global,feeConfig,mintSupply,bondingCurve:state.bondingCurve,quoteMint:state.quoteMint};

  if (side === 'buy') {
    const solAmount = tradeUnits(amount, quoteDecimals);
    // A buy larger than the curve's remaining real tokens (the graduating buy)
    // must request only what remains; Pump refuses more with NotEnoughTokensToBuy.
    const quotedTokens = getBuyTokenAmountFromSolAmount({ ...curveQuote, amount: solAmount });
    const remainingTokens = new BN(String(state.bondingCurve.realTokenReserves));
    const tokenAmount = quotedTokens.gt(remainingTokens) ? remainingTokens : quotedTokens;
    assertPositiveQuoteAmount(tokenAmount, 'token');
    const instructions = await PUMP_SDK.buyV2Instructions({
      global,
      bondingCurveAccountInfo: state.bondingCurveAccountInfo,
      bondingCurve: state.bondingCurve,
      associatedUserAccountInfo: state.associatedUserAccountInfo,
      mint: mintKey,
      user: userKey,
      amount: tokenAmount,
      quoteAmount: solAmount,
      slippage,
      tokenProgram,
      quoteMint: state.quoteMint,
      quoteTokenProgram: state.quoteTokenProgram,
    });
    const feeLamports = await appendTradeAppFee(instructions, { userKey, mint:mintKey, side, tradeReferralQuoteProvider, feePolicy, quoteMint:state.quoteMint, quoteTokenProgram:state.quoteTokenProgram, quoteDecimals, gross:solAmount });
    return { route: 'curve', side, mint: mintKey, user: userKey, inputAmount: Number(amount), slippagePercent: slippage, instructions, quoteAmount: solAmount, outputAmount: tokenAmount, tokenDecimals, quoteMint, quoteDecimals, quoteSymbol, feeLamports, feePolicy, snapshot };
  }

  const tokenAmount = tradeUnits(amount, tokenDecimals);
  const solAmount = getSellSolAmountFromTokenAmount({ ...curveQuote, amount: tokenAmount });
  assertPositiveQuoteAmount(solAmount, quoteSymbol);
  const instructions = await PUMP_SDK.sellV2Instructions({
    global,
    bondingCurveAccountInfo: state.bondingCurveAccountInfo,
    bondingCurve: state.bondingCurve,
    mint: mintKey,
    user: userKey,
    amount: tokenAmount,
    quoteAmount: solAmount,
    slippage,
    tokenProgram,
    quoteMint: state.quoteMint,
    quoteTokenProgram: state.quoteTokenProgram,
  });
  const feeLamports = await appendTradeAppFee(instructions, { userKey, mint:mintKey, side, tradeReferralQuoteProvider, feePolicy, quoteMint:state.quoteMint, quoteTokenProgram:state.quoteTokenProgram, quoteDecimals, gross:solAmount });
  return { route: 'curve', side, mint: mintKey, user: userKey, inputAmount: Number(amount), slippagePercent: slippage, instructions, quoteAmount: solAmount, outputAmount: solAmount, tokenDecimals, quoteMint, quoteDecimals, quoteSymbol, feeLamports, feePolicy, snapshot };
}

export async function submitTrade({ connection, provider, side, mint, user, amount, slippagePercent = 1, feeOwner, feeBps = DEFAULT_TRADE_FEE_BPS, preparedTrade = null, tradeReferralQuoteProvider = null, tokenName = '', tokenSymbol = '', onStatus = () => {}, onPrepared = () => {}, onSetupPrepared, setupStorage, assertWalletCurrent = () => {} }) {
  if (!provider?.signTransaction) throw new Error('Connect a wallet that can sign transactions.');
  onStatus(`Reading ${side} quote and Solana state…`);
  const trade = preparedTrade || await buildTradeTransaction({ connection, side, mint, user, amount, slippagePercent, feeOwner, feeBps,tradeReferralQuoteProvider });
  if(trade.feePolicy?.tradeReferralQuote&&!(Date.parse(trade.feePolicy.tradeReferralQuote.expiresAt)>Date.now()+5000))
    throw new Error('The trading-fee referral quote expired. Review a fresh quote.');
  if (trade.side !== side || !trade.mint.equals(requireMint(mint)) || !trade.user.equals(requireMint(user)) || trade.inputAmount !== Number(amount) || trade.slippagePercent !== Number(slippagePercent)) throw new Error('The trade quote no longer matches the selected trade.');
  assertPositiveQuoteAmount(trade.outputAmount, side === 'sell' ? (trade.quoteSymbol || 'SOL') : 'token');
  if (provider.remoteMobile && trade.quoteMint && trade.quoteMint !== NATIVE_MINT.toBase58())
    throw new Error('Token-paired trades require a wallet that can review the paired-token fee and transfer instructions in-app.');
  await preparePacketSafeTrade({connection,provider,trade,assertWalletCurrent,onStatus,onSetupPrepared,setupStorage,
    refreshTrade:()=>buildTradeTransaction({connection,side,mint,user,amount,slippagePercent,feeOwner,feeBps,tradeReferralQuoteProvider})});
  if(trade.feePolicy?.tradeReferralQuote&&!(Date.parse(trade.feePolicy.tradeReferralQuote.expiresAt)>Date.now()+5000))
    throw new Error('The trading-fee referral quote expired. Review a fresh quote.');
  const latest = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({ recentBlockhash: latest.blockhash, feePayer: user }).add(...trade.instructions);
  if (provider.remoteMobile) {
    const quote = describeTradeQuote(trade, slippagePercent);
    const lamportsText = value => `${value / 1_000_000_000n}.${(value % 1_000_000_000n).toString().padStart(9, '0')}`;
    const targetSpendLamports = side === 'buy' ? BigInt(trade.quoteAmount.toString()) : 0n;
    const maximumSpendLamports = side === 'buy'
      ? trade.maximumInputAmount
        ? BigInt(trade.maximumInputAmount.toString())
        : targetSpendLamports + targetSpendLamports * BigInt(Math.floor(Number(slippagePercent) * 10)) / 1000n
      : 0n;
    const appFeeLamports = BigInt(trade.feeLamports || 0);
    transaction.fundedTradeSummary = {
      side,
      mint:trade.mint.toBase58(),
      tokenName:String(tokenName || tokenSymbol || 'Token').slice(0, 80),
      tokenSymbol:String(tokenSymbol || 'token').slice(0, 16),
      tokenAmount:side === 'sell' ? String(trade.inputAmount) : quote.expected.toFixed(Math.min(9, trade.tokenDecimals)),
      minimumTokenAmount:side === 'buy' ? quote.minimum.toFixed(Math.min(9, trade.tokenDecimals)) : null,
      spendSol:side === 'buy' ? lamportsText(targetSpendLamports) : null,
      maximumSpendSol:side === 'buy' ? lamportsText(maximumSpendLamports) : null,
      targetTotalSol:side === 'buy' ? lamportsText(targetSpendLamports + appFeeLamports) : null,
      maximumTotalSol:side === 'buy' ? lamportsText(maximumSpendLamports + appFeeLamports) : null,
      expectedSol:side === 'sell' ? quote.expectedNetSol.toFixed(9) : null,
      minimumSol:side === 'sell' ? quote.minimumNetSol.toFixed(9) : null,
      appFeeSol:lamportsText(appFeeLamports),
    };
  }
  assertWalletCurrent();
  onStatus('Waiting for wallet approval…');
  const reviewed=Transaction.from(transaction.serialize({requireAllSignatures:false,verifySignatures:false}));
  const walletSigned = await provider.signTransaction(transaction);
  assertWalletCurrent();
  if(trade.feePolicy?.tradeReferralQuote&&!(Date.parse(trade.feePolicy.tradeReferralQuote.expiresAt)>Date.now()+5000))
    throw new Error('The trading-fee referral quote expired during wallet approval. Review a fresh quote.');
  // Compare canonical wire transactions on both sides. Compilation promotes
  // account permissions across instructions; wallet objects can retain the
  // original per-instruction flags or come from another web3.js instance.
  let signed;
  try { signed = Transaction.from(walletSigned.serialize()); }
  catch { throw new Error('Wallet returned an invalid trade transaction. Nothing was submitted.'); }
  if (!signed.verifySignatures()) throw new Error('Wallet returned an invalid trade signature. Nothing was submitted.');
  if (provider.remoteMobile) signed.fundedLastValidBlockHeight = walletSigned.fundedLastValidBlockHeight;
  if(provider.remoteMobile)reviewed.recentBlockhash=signed.recentBlockhash;
  if(!inspectPhantomTradeTransaction(reviewed,signed).ok)throw new Error('Wallet changed the reviewed trade. Nothing was submitted.');
  const signedBlockhash = signed.recentBlockhash || latest.blockhash;
  const lastValidBlockHeight = signed.fundedLastValidBlockHeight || latest.lastValidBlockHeight;
  if (provider.remoteMobile) {
    const currentHeight = await connection.getBlockHeight('confirmed');
    if (currentHeight >= lastValidBlockHeight - 10) throw new Error('The Solana transaction expired during phone approval. Preview the trade and sign again.');
  }
  const wire=signed.serialize(),signature=bs58.encode(signed.signature);
  await onPrepared({signature,lastValidBlockHeight,blockhash:signedBlockhash});
  assertWalletCurrent();
  try {
    onStatus('Wallet signed. Submitting trade to Solana…');
    const returned=await connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: 'confirmed',maxRetries:2 });
    if(returned!==signature)throw new Error('RPC returned a different signature. Check the saved trade before retrying.');
  } catch (error) {
    error.signature=signature;error.lastValidBlockHeight=lastValidBlockHeight;
    throw error;
  }
  if (provider.remoteMobile && typeof provider.reportTradeSubmission === 'function') {
    try { await provider.reportTradeSubmission(signature); } catch { /* A status update must not undo a submitted trade. */ }
  }
  onStatus('Confirming trade on Solana…');
  try {
    // HTTP receipt polling also works when a proxy cannot establish WebSockets.
    // Keep the signed identity and expiry on every uncertain outcome.
    const confirmation = await waitForSignatureConfirmation(connection, {
      signature, lastValidBlockHeight, commitment:'confirmed', pollIntervalMs:1500,
    });
    assertTradeConfirmed(confirmation);
  } catch (error) {
    error.signature = signature;error.lastValidBlockHeight=lastValidBlockHeight;
    throw error;
  }
  return { ...trade, signature,lastValidBlockHeight, confirmedAt: new Date().toISOString() };
}
