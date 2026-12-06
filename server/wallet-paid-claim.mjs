import nacl from 'tweetnacl';
import { PublicKey, Transaction } from '@solana/web3.js';

// Manual claims (creator fees, referral bonus, X rewards) are paid for by the claimer's
// wallet. The server builds the exact claim transaction with the claimer as fee payer and
// returns it unsigned; the wallet signs it; the server then checks that the wallet signed
// exactly that payout before it adds the router authority's signature and broadcasts.
// The wallet may only set a fresh recent blockhash; any other change is rejected.
export const WALLET_SIGNATURE_STATUS = 'awaiting-wallet-signature';
const FEE_PER_SIGNATURE = 5000n;
const list = value => Array.isArray(value) ? value : [value];

export function prepareWalletPaidClaim({ instructions, wallet, blockhash }) {
  const items = list(instructions);
  if (!blockhash) throw new Error('A recent blockhash is required.');
  if (!items.length || items.some(item => !item)) throw new Error('Claim instructions are required.');
  return new Transaction({ feePayer:new PublicKey(wallet), recentBlockhash:blockhash }).add(...items)
    .serialize({ requireAllSignatures:false, verifySignatures:false }).toString('base64');
}

// Returns the transaction with only the wallet's signature; the caller adds the authority's.
export function verifyWalletPaidClaim({ signedTransaction, instructions, wallet, authority }) {
  if (typeof signedTransaction !== 'string' || signedTransaction.length > 2400 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signedTransaction))
    throw Object.assign(new Error('The signed claim has an invalid encoding.'), { status:400 });
  let signed;
  try { signed = Transaction.from(Buffer.from(signedTransaction, 'base64')); }
  catch { throw Object.assign(new Error('The signed claim cannot be decoded.'), { status:400 }); }
  if (!signed.recentBlockhash) throw Object.assign(new Error('The signed claim has no blockhash.'), { status:400 });
  const walletKey = new PublicKey(wallet), authorityKey = new PublicKey(authority);
  const expected = new Transaction({ feePayer:walletKey, recentBlockhash:signed.recentBlockhash }).add(...list(instructions));
  const message = expected.serializeMessage();
  if (!signed.serializeMessage().equals(message))
    throw Object.assign(new Error('The claim no longer matches what your wallet approved. Claim again.'), { status:409, code:'WALLET_CLAIM_CHANGED' });
  const walletSignature = signed.signatures.find(entry => entry.publicKey.equals(walletKey))?.signature;
  if (!walletSignature || !nacl.sign.detached.verify(message, walletSignature, walletKey.toBytes()))
    throw Object.assign(new Error('The claiming wallet has not signed this claim.'), { status:403 });
  if (signed.signatures.some(entry => entry.publicKey.equals(authorityKey) && entry.signature))
    throw Object.assign(new Error('The payout authority signature is added by the app.'), { status:400 });
  expected.addSignature(walletKey, Buffer.from(walletSignature));
  return expected;
}

// The journal's expiry for a wallet-chosen blockhash: never earlier than the real one.
// Returns null when the blockhash is no longer valid (the approval expired).
export async function walletClaimExpiry(connection, blockhash) {
  const [valid, height] = await Promise.all([connection.isBlockhashValid(blockhash, { commitment:'confirmed' }),
    connection.getBlockHeight('confirmed')]);
  return valid?.value ? height + 151 : null;
}

// The fee payer must keep its rent-exempt minimum after paying the fee.
// `extraLamports` covers anything else the wallet pays for, such as opening its token account.
export async function walletFeeShortfall({ connection, wallet, signatures = 2, extraLamports = 0n }) {
  const [balance, rent] = await Promise.all([connection.getBalance(new PublicKey(wallet), 'confirmed'),
    connection.getMinimumBalanceForRentExemption(0, 'confirmed')]);
  const needed = BigInt(rent) + FEE_PER_SIGNATURE * BigInt(signatures) + BigInt(extraLamports);
  return BigInt(balance) >= needed ? 0n : needed - BigInt(balance);
}

export function walletFeeShortfallError(shortfall) {
  const sol = Number(shortfall) / 1e9;
  return { status:409, code:'WALLET_FEE_FUNDS_REQUIRED', minimumTopUpLamports:String(shortfall),
    error:`Your wallet pays the network fee for claims. Add at least ${sol.toFixed(6)} SOL to it, then claim again.` };
}

// Builds the [status, body] answer to an unsigned claim request: either the transaction the
// wallet must sign, or why the wallet cannot pay the fee yet. `read` runs one RPC read.
// `batches` (lists of instructions) asks for several transactions the wallet approves at once.
export async function walletClaimRequest({ claimRead, wallet, instructions, batches = null, extraLamports = 0n, details }) {
  let latest, shortfall;
  try { [latest, shortfall] = await claimRead(({ connection }) => Promise.all([connection.getLatestBlockhash('confirmed'),
    walletFeeShortfall({ connection, wallet, signatures:2 * (batches?.length || 1), extraLamports })])); }
  catch { return [503, { error:'A recent blockhash is unavailable. Retry shortly.', retryable:true }]; }
  if (shortfall > 0n) { const error = walletFeeShortfallError(shortfall); return [error.status, error]; }
  const build = items => prepareWalletPaidClaim({ instructions:items, wallet, blockhash:latest.blockhash });
  return [202, walletSignatureRequest({ ...details, lastValidBlockHeight:latest.lastValidBlockHeight,
    ...(batches ? { transactions:batches.map(build) } : { transaction:build(instructions) }) })];
}

// One response shape for every route: the transaction the wallet must sign.
export function walletSignatureRequest({ transaction, ...details }) {
  return { status:WALLET_SIGNATURE_STATUS, ...details, transaction,
    message:'Approve the claim in your wallet. Your wallet pays the network fee.' };
}
