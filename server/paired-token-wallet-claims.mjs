import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { buildTokenApprovalInstruction, buildTokenDisbursementInstruction, deriveTokenLedgerV3, decodeTokenLedgerV3,
  deriveAgencyPolicyV3 } from '../mint-router-v3-token.js';
import { signTransaction } from './transaction-signing.mjs';
import { verifyWalletPaidClaim, walletClaimExpiry } from './wallet-paid-claim.mjs';
import {walletClaimAtaRent} from './wallet-claim-ata-rent.mjs';

const fail = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
export const pairedRewardVault = (programId, keeper, mint) => PublicKey.findProgramAddressSync(
  [Buffer.from('reward-vault-v1'), new PublicKey(keeper).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(programId))[0];

// One pair-token claim payout (creator fees, one referral level, or the X share into the coin's
// reward vault) as unsigned instructions. The claimer's wallet pays the network fee and opens
// its own token account if needed. The withdrawal ID follows the coin's on-chain withdrawn
// total, so the same claim is rebuilt identically when the signed transaction comes back,
// and a second copy of it can never pay again (its receipt account already exists).
export async function pairedClaimInstructions({ connection, programId, keeper, launch, quoteMint, share, wallet }) {
  const program = new PublicKey(programId), coin = new PublicKey(launch.mint), quote = new PublicKey(quoteMint);
  const payer = new PublicKey(wallet), creator = new PublicKey(launch.creatorWallet), amount = BigInt(share.claimable);
  if (amount <= 0n) throw fail(409, 'Nothing is unclaimed for this coin right now.');
  const ledgerAddress = deriveTokenLedgerV3(program, coin, quote);
  const x = share.kind === 'x', owner = x ? pairedRewardVault(program, keeper.publicKey, coin) : payer;
  const [quoteInfo, ledgerInfo, agencyInfo, vaultInfo] = await connection.getMultipleAccountsInfo(
    [quote, ledgerAddress, deriveAgencyPolicyV3(program, coin), owner], 'confirmed');
  if (!quoteInfo || !ledgerInfo?.owner.equals(program)) throw fail(503, 'The paired-token ledger is unavailable.');
  if (x && !vaultInfo) throw fail(409, 'This coin has no reward vault yet.');
  const tokenProgram = quoteInfo.owner, ledger = decodeTokenLedgerV3(ledgerInfo.data);
  const category = share.kind === 'referral' ? share.level + 1 : 0;
  const beneficiary = share.kind === 'creator' ? 0 : x ? 1 : category + 2;
  const withdrawalId = createHash('sha256')
    .update(`funded.paired-claim.v1:${coin.toBase58()}:${quote.toBase58()}:${category}:${beneficiary}:${ledger.withdrawn[category]}`).digest();
  const destination = getAssociatedTokenAddressSync(quote, owner, true, tokenProgram);
  const base = { programId:program, mint:coin, quoteMint:quote, authority:keeper.publicKey, creator, withdrawalId, category,
    beneficiary, amount, agency:Boolean(agencyInfo), automation:true };
  const instructions = [createAssociatedTokenAccountIdempotentInstruction(x ? keeper.publicKey : payer, destination, owner, quote, tokenProgram)];
  if (share.kind === 'referral') instructions.push(buildTokenApprovalInstruction({ ...base, recipient:owner }));
  instructions.push(buildTokenDisbursementInstruction({ ...base, tokenProgram, recipientOwner:owner, holderAmount:0n }));
  return { instructions, destination, owner, quoteMint:quote, tokenProgram, category, beneficiary, amount, ledgerAddress, program, level:share.level || null };
}

const tokenBalance = async (connection, address) => {
  try { return BigInt((await connection.getTokenAccountBalance(address, 'finalized')).value.amount); }
  catch (error) { if (!await connection.getAccountInfo(address, 'finalized')) return 0n; throw error; }
};

async function finalized(connection, signature, { timeoutMs, pollMs, sleep }) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory:true }))?.value?.[0];
    if (status?.err) throw fail(409, `The claim transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'finalized') return;
    await sleep(pollMs);
  }
  throw fail(202, 'The claim was sent and is still being confirmed. Check again shortly.', 'PAIRED_CLAIM_PENDING');
}

// Checks the wallet signed exactly the prepared payout, adds the authority's signature, sends
// it and confirms the coin's ledger and the recipient's token account moved by the payout.
export async function submitPairedClaim({ connection, keeper, built, signedTransaction, wallet, sign = signTransaction,
  timeoutMs = 90_000, pollMs = 1000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const transaction = verifyWalletPaidClaim({ signedTransaction, instructions:built.instructions, wallet, authority:keeper.publicKey });
  if (await walletClaimExpiry(connection, transaction, {extraLamports:built.extraLamports??0n,
    extraRent:async()=>built.owner.equals(new PublicKey(wallet))
      ?walletClaimAtaRent({connection,mint:built.quoteMint,owner:built.owner,destination:built.destination,tokenProgram:built.tokenProgram}):0}) === null)
    throw fail(409, 'The wallet approval expired. Claim again.', 'WALLET_APPROVAL_EXPIRED');
  const [before, ledgerBefore] = await Promise.all([tokenBalance(connection, built.destination),
    connection.getAccountInfo(built.ledgerAddress, 'finalized').then(info => decodeTokenLedgerV3(info.data))]);
  await sign(transaction, [keeper], { mode:'partial' });
  const signature = bs58.encode(transaction.signature);
  await connection.sendRawTransaction(transaction.serialize(), { skipPreflight:false, preflightCommitment:'confirmed', maxRetries:2 });
  await finalized(connection, signature, { timeoutMs, pollMs, sleep });
  const [after, ledgerAfter] = await Promise.all([tokenBalance(connection, built.destination),
    connection.getAccountInfo(built.ledgerAddress, 'finalized').then(info => decodeTokenLedgerV3(info.data))]);
  if (after - before !== built.amount || ledgerAfter.withdrawn[built.category] - ledgerBefore.withdrawn[built.category] !== built.amount)
    throw fail(409, `Finalized claim ${signature} lacks exact ledger and token account deltas.`);
  return { signature, amount:String(built.amount), recipient:built.owner.toBase58(), balanceDeltaVerified:true };
}
