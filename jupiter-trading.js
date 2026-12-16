import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, AddressLookupTableAccount } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import { apiRequest } from './client.js';
import { waitForSignatureConfirmation } from './funded-burn.js';

// Mainnet swaps for any token through Jupiter routing. The server only relays
// Jupiter's public instructions, lookup tables and a blockhash; this module
// checks every instruction's program, appends Richpad's SOL fee transfer itself
// and asks the wallet to sign the exact message it built.
export const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const ALLOWED = new Set([JUPITER_PROGRAM_ID, COMPUTE_BUDGET, ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58(), SystemProgram.programId.toBase58()]);
const REBUILD_AFTER_MS = 20_000;
// Preserve the reviewed route independently of the mutable preview and wallet.
const mobileReviews = new WeakMap();
const amountString = amount => typeof amount === 'string' ? amount.trim() : Number(amount).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 9 });
const compileSwap = trade => new TransactionMessage({ payerKey: trade.user, recentBlockhash: trade.jupiter.blockhash, instructions: trade.jupiter.instructions })
  .compileToV0Message(trade.jupiter.lookupTables);

function unitsText(raw, decimals = 9) {
  const digits = raw.toString().padStart(decimals + 1, '0');
  return decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits;
}

function mobileSummary(trade, message, { provider, side, mint, user, amount, slippagePercent, feeOwner, feeBps, tokenName, tokenSymbol }) {
  if (trade.quoteMint !== NATIVE_MINT.toBase58() || trade.quoteDecimals !== 9 || trade.quoteSymbol !== 'SOL')
    throw Error('Mobile Jupiter review supports SOL input or output only.');
  const review = mobileReviews.get(trade);
  if (!review || review.builtAt !== trade.jupiter.builtAt || Date.now() - review.builtAt > REBUILD_AFTER_MS)
    throw Error('The mobile swap review expired. Refresh the quote before signing.');
  const buy = side === 'buy', decimals = trade.tokenDecimals;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 9 || !Number.isSafeInteger(trade.feeLamports)
    || !Number.isSafeInteger(review.expiry) || review.expiry <= 0 || review.expiry !== trade.jupiter.lastValidBlockHeight
    || review.decimals !== decimals || review.side !== side || trade.side !== side || String(mint) !== review.mint || String(trade.mint) !== review.mint
    || String(user) !== review.user || String(provider.publicKey) !== review.user || String(trade.user) !== review.user
    || Number(slippagePercent) !== review.slippage || trade.slippagePercent !== review.slippage
    || String(feeOwner) !== review.feeOwner || trade.feePolicy.feeOwner !== review.feeOwner || Number(feeBps) !== review.bps || trade.feePolicy.feeBps !== review.bps
    || BigInt(trade.feeLamports) !== review.fee || trade.outputAmount !== review.output || trade.minimumOutputAmount !== review.minimum
    || trade.quoteAmount !== (buy ? review.input : review.minimum) || trade.inputAmount !== Number(amount)
    || message.header.numRequiredSignatures !== 1 || !review.bytes.equals(Buffer.from(message.serialize())))
    throw Error('The wallet or reviewed Jupiter swap changed. Review the quote again.');
  const [whole, fraction = ''] = amountString(amount).split('.');
  const precision = buy ? 9 : decimals;
  if (!/^\d+(?:\.\d+)?$/.test(amountString(amount)) || fraction.length > precision || review.input <= 0n
    || BigInt(whole + fraction.padEnd(precision, '0')) !== review.input)
    throw Error('The amount differs from the reviewed Jupiter swap.');
  const clean = (text, length) => String(text || '').replace(/[\x00-\x1f<>]/g, '').trim().slice(0, length);
  const symbol = clean(tokenSymbol, 16) || 'Token';
  const summary = { side, mint: review.mint, quoteMint: trade.quoteMint, tokenName: clean(tokenName, 80) || symbol, tokenSymbol: symbol,
    tokenAmount: unitsText(buy ? review.output : review.input, decimals), appFeeSol: unitsText(review.fee) };
  // Jupiter ExactIn spends exactly the requested amount. On sells the SOL
  // transfer is based on the minimum output and is identical in either case.
  if (!buy) return { ...summary, expectedSol: unitsText(review.output - review.fee), minimumSol: unitsText(review.minimum - review.fee) };
  const spendSol = unitsText(review.input), total = unitsText(review.input + review.fee);
  return { ...summary, spendSol, maximumSpendSol: spendSol, targetTotalSol: total, maximumTotalSol: total,
    minimumTokenAmount: unitsText(review.minimum, decimals) };
}
// Wallet guard program Phantom appends (assertion-only instructions).
const LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
const MAX_COMPUTE_UNITS = 1_400_000n;
const MAX_PRIORITY_FEE_LAMPORTS = 5_000_000n;

const sameInstruction = (a, b) => a.programId.equals(b.programId) && Buffer.from(a.data).equals(Buffer.from(b.data))
  && a.keys.length === b.keys.length && a.keys.every((key, index) => key.pubkey.equals(b.keys[index].pubkey));

// Wallets may re-sign a modified message (Phantom adds Lighthouse guard
// assertions and can reset compute-budget prices). Accept only that: same fee
// payer and blockhash, every reviewed non-compute-budget instruction in order,
// extra instructions limited to Lighthouse assertions and bounded compute budget.
export function verifyWalletSwapMessage({ reviewedBytes, signedMessage, instructions, lookupTables, user, blockhash }) {
  if (Buffer.from(signedMessage.serialize()).equals(reviewedBytes)) return { modified: false };
  let decoded;
  try { decoded = TransactionMessage.decompile(signedMessage, { addressLookupTableAccounts: lookupTables }); }
  catch { throw Error('Wallet changed the reviewed swap in a way that cannot be checked. Nothing was submitted.'); }
  if (!decoded.payerKey.equals(user) || decoded.recentBlockhash !== blockhash) throw Error('Wallet changed the fee payer or blockhash of the reviewed swap. Nothing was submitted.');
  const expected = instructions.filter(ix => ix.programId.toBase58() !== COMPUTE_BUDGET);
  const reviewedBudget = instructions.filter(ix => ix.programId.toBase58() === COMPUTE_BUDGET);
  let cursor = 0, units = MAX_COMPUTE_UNITS, microLamports = 0n;
  for (const ix of decoded.instructions) {
    const program = ix.programId.toBase58();
    if (cursor < expected.length && sameInstruction(ix, expected[cursor])) { cursor++; continue; }
    if (program === COMPUTE_BUDGET && !ix.keys.length) {
      const data = Buffer.from(ix.data);
      if (reviewedBudget.some(item => sameInstruction(item, ix)) && ![2, 3].includes(data[0])) continue;
      if (data[0] === 2 && data.length === 5) { units = BigInt(data.readUInt32LE(1)); if (units < 1n || units > MAX_COMPUTE_UNITS) throw Error('Wallet set an unsafe compute limit. Nothing was submitted.'); continue; }
      if (data[0] === 3 && data.length === 9) { microLamports = data.readBigUInt64LE(1); continue; }
      throw Error('Wallet added an unexpected compute-budget instruction. Nothing was submitted.');
    }
    if (program === LIGHTHOUSE && !ix.keys.some(key => key.isSigner && !key.pubkey.equals(user))) continue;
    throw Error('Wallet added an unexpected instruction to the reviewed swap. Nothing was submitted.');
  }
  if (cursor !== expected.length) throw Error('Wallet removed part of the reviewed swap. Nothing was submitted.');
  const priorityFee = (units * microLamports + 999_999n) / 1_000_000n;
  if (priorityFee > MAX_PRIORITY_FEE_LAMPORTS) throw Error('Wallet raised the priority fee above 0.005 SOL. Nothing was submitted.');
  return { modified: true, priorityFeeLamports: Number(priorityFee) };
}

function toInstruction(raw, user) {
  if (!raw?.programId || !Array.isArray(raw.accounts) || typeof raw.data !== 'string') throw Error('The swap route returned an invalid instruction.');
  if (!ALLOWED.has(raw.programId)) throw Error('The swap route uses an unexpected program. Nothing was signed.');
  const instruction = new TransactionInstruction({ programId: new PublicKey(raw.programId), data: Buffer.from(raw.data, 'base64'),
    keys: raw.accounts.map(account => ({ pubkey: new PublicKey(account.pubkey), isSigner: Boolean(account.isSigner), isWritable: Boolean(account.isWritable) })) });
  // System instructions may only fund the wallet's own wrapped-SOL account.
  if (raw.programId === SystemProgram.programId.toBase58()) {
    const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, user, true).toBase58();
    const transfer = instruction.data.length >= 4 && instruction.data.readUInt32LE(0) === 2;
    if (!transfer || instruction.keys[0]?.pubkey.toBase58() !== user.toBase58() || instruction.keys[1]?.pubkey.toBase58() !== wsol)
      throw Error('The swap route moves SOL to an unexpected account. Nothing was signed.');
  }
  if (instruction.keys.some(key => key.isSigner && !key.pubkey.equals(user))) throw Error('The swap route requires another signer. Nothing was signed.');
  return instruction;
}

export async function buildJupiterTrade({ side, mint, user, amount, slippagePercent = 1, feeOwner, feeBps = 100, request = apiRequest }) {
  const mintKey = new PublicKey(String(mint)), userKey = user instanceof PublicKey ? user : new PublicKey(String(user));
  const slippage = Number(slippagePercent), bps = Number(feeBps);
  if (!['buy', 'sell'].includes(side)) throw Error('Trade side must be buy or sell.');
  if (!Number.isFinite(slippage) || slippage < 0.1 || slippage > 10) throw Error('Slippage must be between 0.1% and 10%.');
  if (!feeOwner || !Number.isInteger(bps) || bps < 0 || bps > 500) throw Error('Trading is disabled until the app fee wallet is configured.');
  const feeOwnerKey = new PublicKey(feeOwner);
  const amountText = amountString(amount);
  const response = await request('/api/trade/jupiter/build', { method: 'POST', body: { side, mint: mintKey.toBase58(), user: userKey.toBase58(), amount: amountText, slippageBps: Math.round(slippage * 100) },
    signal: AbortSignal.timeout(20_000) });
  const data = response.data;
  if (!response.available || data?.mint !== mintKey.toBase58() || data.user !== userKey.toBase58() || data.side !== side) throw Error(data?.error || 'Swap quote is unavailable. Try again.');
  const inAmount = BigInt(data.quote.inAmount), outAmount = BigInt(data.quote.outAmount), minimum = BigInt(data.quote.otherAmountThreshold);
  if (inAmount !== BigInt(data.amount) || outAmount <= 0n || minimum <= 0n || minimum > outAmount) throw Error('The swap quote did not match the requested amount.');
  const feeLamports = (side === 'buy' ? inAmount : minimum) * BigInt(bps) / 10_000n;
  const raw = data.instructions;
  const instructions = [...raw.computeBudgetInstructions, ...raw.setupInstructions, raw.swapInstruction, ...(raw.cleanupInstruction ? [raw.cleanupInstruction] : []), ...raw.otherInstructions]
    .map(item => toInstruction(item, userKey));
  if (!instructions.some(item => item.programId.toBase58() === JUPITER_PROGRAM_ID)) throw Error('The swap route is missing its Jupiter instruction.');
  if (feeLamports > 0n) instructions.push(SystemProgram.transfer({ fromPubkey: userKey, toPubkey: feeOwnerKey, lamports: feeLamports }));
  const lookupTables = data.lookupTables.map(table => new AddressLookupTableAccount({ key: new PublicKey(table.key),
    state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: table.addresses.map(key => new PublicKey(key)) } }));
  const trade = { route: 'jupiter', side, mint: mintKey, user: userKey, inputAmount: Number(amount), slippagePercent: slippage, tokenDecimals: data.decimals,
    quoteMint: NATIVE_MINT.toBase58(), quoteDecimals: 9, quoteSymbol: 'SOL',
    quoteAmount: side === 'buy' ? inAmount : minimum, outputAmount: outAmount, minimumOutputAmount: minimum, maximumInputAmount: null,
    feeLamports: Number(feeLamports), feePolicy: { enabled: true, feeOwner: feeOwnerKey.toBase58(), feeBps: bps },
    priceImpactPct: Number(data.quote.priceImpactPct) || 0, routes: data.quote.routes || [],
    jupiter: { instructions, lookupTables, blockhash: data.blockhash, lastValidBlockHeight: data.lastValidBlockHeight, builtAt: Date.now() } };
  mobileReviews.set(trade, { side, mint: String(mintKey), user: String(userKey), feeOwner: String(feeOwnerKey), slippage, bps,
    input: inAmount, output: outAmount, minimum, fee: feeLamports, decimals: data.decimals, builtAt: trade.jupiter.builtAt,
    expiry: data.lastValidBlockHeight, bytes: Buffer.from(compileSwap(trade).serialize()) });
  return trade;
}

export async function submitJupiterTrade({ connection, provider, side, mint, user, amount, slippagePercent = 1, feeOwner, feeBps = 100, preparedTrade = null,
  tokenName, tokenSymbol, onStatus = () => {}, onPrepared = () => {}, assertWalletCurrent = () => {} }) {
  if (!provider?.signTransaction) throw Error('Connect a wallet that can sign transactions.');
  const mobile = Boolean(provider.remoteMobile);
  onStatus('Reading the current swap route…');
  let trade = preparedTrade;
  if (mobile && trade && trade.route !== 'jupiter') throw Error('Review a Jupiter SOL quote before signing on mobile.');
  if (!trade || (!mobile && (trade.route !== 'jupiter' || Date.now() - trade.jupiter.builtAt > REBUILD_AFTER_MS)))
    trade = await buildJupiterTrade({ side, mint, user, amount, slippagePercent, feeOwner, feeBps });
  const message = compileSwap(trade);
  const transaction = new VersionedTransaction(message);
  const original = transaction.serialize();
  if (original.length > 1232) throw Error('This swap route is too large for one Solana transaction. Try a different amount. Nothing was signed.');
  const reviewed = Buffer.from(message.serialize());
  let lastValidBlockHeight = trade.jupiter.lastValidBlockHeight;
  if (mobile) {
    transaction.fundedTradeSummary = mobileSummary(trade, message, { provider, side, mint, user, amount, slippagePercent, feeOwner, feeBps, tokenName, tokenSymbol });
    transaction.fundedLastValidBlockHeight = lastValidBlockHeight;
  }
  assertWalletCurrent();
  onStatus('Waiting for wallet approval…');
  // Wallets that can sign and send (Phantom) submit through their own RPC and
  // apply their own guard instructions; every instruction was checked above.
  if (!mobile && typeof provider.signAndSendTransaction === 'function') {
    const sent = await provider.signAndSendTransaction(transaction, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2 });
    const receipt = sent?.signature ?? sent;
    const signature = typeof receipt === 'string' ? receipt : receipt instanceof Uint8Array && receipt.length === 64 ? bs58.encode(receipt) : null;
    if (!signature) throw Error('Wallet did not return a swap signature. Check your wallet activity before retrying.');
    try {
      // This path has already submitted through the wallet's RPC.
      await onPrepared({ signature, lastValidBlockHeight, blockhash: message.recentBlockhash });
      assertWalletCurrent();
      onStatus('Confirming swap on Solana…');
      const confirmation = await waitForSignatureConfirmation(connection, { signature, lastValidBlockHeight, commitment: 'confirmed', pollIntervalMs: 1500 });
      if (!confirmation?.value || confirmation.value.err) throw Error(`Swap did not confirm successfully${confirmation?.value?.err ? `: ${JSON.stringify(confirmation.value.err)}` : '.'}`);
    } catch (error) {
      try { error.signature = signature; error.lastValidBlockHeight = lastValidBlockHeight; }
      catch { throw Object.assign(new Error(error?.message || 'Swap receipt verification is pending.', { cause: error }), { signature, lastValidBlockHeight }); }
      throw error;
    }
    return { ...trade, signature, lastValidBlockHeight, confirmedAt: new Date().toISOString() };
  }
  const signed = await provider.signTransaction(transaction);
  assertWalletCurrent();
  const wire = Uint8Array.from(signed.serialize());
  const signedTx = VersionedTransaction.deserialize(wire);
  const blockhash = signedTx.message.recentBlockhash;
  if (mobile) {
    lastValidBlockHeight = signed.fundedLastValidBlockHeight;
    if (!Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight <= 0) throw Error('Missing verified mobile swap expiry.');
    const { verifyPhantomMobileTransaction } = await import('./phantom-mobile-crypto.js');
    verifyPhantomMobileTransaction(VersionedTransaction.deserialize(original), bs58.encode(wire), mobileReviews.get(trade).user, blockhash);
    const [height, valid] = await Promise.all([connection.getBlockHeight('confirmed'), connection.isBlockhashValid(blockhash, 'confirmed')]);
    if (!Number.isSafeInteger(height) || height < 0 || height >= lastValidBlockHeight - 10 || valid?.value !== true)
      throw Error('The mobile swap blockhash expired. Review a fresh quote before signing.');
    assertWalletCurrent();
  } else verifyWalletSwapMessage({ reviewedBytes: reviewed, signedMessage: signedTx.message, instructions: trade.jupiter.instructions,
    lookupTables: trade.jupiter.lookupTables, user: trade.user, blockhash: trade.jupiter.blockhash });
  const signature = bs58.encode(signedTx.signatures[0]);
  if (!signedTx.signatures[0] || signedTx.signatures[0].every(byte => byte === 0)) throw Error('Wallet did not sign the swap. Nothing was submitted.');
  await onPrepared({ signature, lastValidBlockHeight, blockhash });
  if (mobile) assertWalletCurrent();
  try {
    onStatus('Wallet signed. Submitting swap to Solana…');
    const returned = await connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2 });
    if (returned !== signature) throw Error('RPC returned a different signature. Check the saved trade before retrying.');
  } catch (error) { error.signature = signature; error.lastValidBlockHeight = lastValidBlockHeight; error.blockhash = blockhash; throw error; }
  if (mobile) {
    try { await provider.reportTradeSubmission?.(signature); } catch { /* The signed original is already saved and submitted. */ }
  }
  onStatus('Confirming swap on Solana…');
  try {
    const confirmation = await waitForSignatureConfirmation(connection, { signature, lastValidBlockHeight, commitment: 'confirmed', pollIntervalMs: 1500 });
    if (!confirmation?.value || confirmation.value.err) throw Error(`Swap did not confirm successfully${confirmation?.value?.err ? `: ${JSON.stringify(confirmation.value.err)}` : '.'}`);
  } catch (error) { error.signature = signature; error.lastValidBlockHeight = lastValidBlockHeight; error.blockhash = blockhash; throw error; }
  return { ...trade, signature, blockhash, lastValidBlockHeight, confirmedAt: new Date().toISOString() };
}
