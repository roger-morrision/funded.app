import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';
import { PublicKey, Transaction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { buildTokenDisbursementInstruction, deriveAgencyPolicyV3 } from '../mint-router-v3-token.js';
import { signTransaction } from './transaction-signing.mjs';
import { PAIRED_X_CLAIMS } from './paired-token-claims.mjs';

// A pair-token X reward is paid in two steps, like the SOL one: the X share of the coin's
// creator-directed budget moves into the coin's reward vault (category 0, beneficiary 1,
// no holder part, so the program books it as the X share), then the reward scheduler pays
// the X owner's wallet from the vault. The funding signature is journaled before broadcast
// and a later claim finishes a signed or funded row before anything new is sent.
const open = (state, mint) => Object.values(state[PAIRED_X_CLAIMS] || {})
  .find(row => row?.mint === mint && ['signed', 'funded'].includes(row.status)) || null;

async function finality(connection, row) {
  const status = (await connection.getSignatureStatuses([row.signature], { searchTransactionHistory: true }))?.value?.[0];
  if (status?.err) return 'failed';
  if (status?.confirmationStatus === 'finalized') return 'finalized';
  if (!status && row.lastValidBlockHeight && await connection.getBlockHeight('finalized') > row.lastValidBlockHeight) return 'dropped';
  return 'pending';
}

export async function claimPairedXReward({ connection, programId, keeper, launch, quoteMint, wallet, xUserId, amount, store,
  scheduler, rewardStore, now = () => Date.now(), maxPolls = 60, pollMs = 1000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const mint = launch.mint, program = new PublicKey(programId), coin = new PublicKey(mint), quote = new PublicKey(quoteMint);
  const set = (signature, change) => store.update(state => {
    const row = state[PAIRED_X_CLAIMS]?.[signature];
    if (!row) throw new Error('Paired X claim journal row is missing.');
    return state[PAIRED_X_CLAIMS][signature] = { ...row, ...change };
  });
  let row = open(await store.read(), mint);
  if (row?.status === 'signed') {
    let outcome = 'pending';
    for (let poll = 0; poll < maxPolls && outcome === 'pending'; poll++) {
      outcome = await finality(connection, row);
      if (outcome === 'pending' && poll < maxPolls - 1) await sleep(pollMs);
    }
    if (outcome === 'pending') return { status: 'verification-pending', signature: row.signature, amount: row.amount };
    row = await set(row.signature, outcome === 'finalized'
      ? { status: 'funded', fundedAt: Math.floor(now() / 1000) } : { status: outcome, closedAt: new Date(now()).toISOString() });
    if (row.status !== 'funded') row = null;
  }
  if (!row) {
    const pay = BigInt(amount);
    if (pay <= 0n) throw Object.assign(new Error('No unclaimed X reward remains for this coin.'), { status: 409 });
    const tokenProgram = (await connection.getAccountInfo(quote, 'finalized')).owner;
    const agency = Boolean(await connection.getAccountInfo(deriveAgencyPolicyV3(program, coin), 'finalized'));
    const [vault] = PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'), keeper.publicKey.toBuffer(), coin.toBuffer()], program);
    if (!await connection.getAccountInfo(vault, 'finalized')) throw Object.assign(new Error('This coin has no reward vault yet.'), { status: 409 });
    const vaultToken = getAssociatedTokenAddressSync(quote, vault, true, tokenProgram);
    const latest = await connection.getLatestBlockhash('finalized');
    const transaction = new Transaction({ feePayer: keeper.publicKey, recentBlockhash: latest.blockhash }).add(
      createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, vaultToken, vault, quote, tokenProgram),
      buildTokenDisbursementInstruction({ programId: program, mint: coin, quoteMint: quote, tokenProgram, authority: keeper.publicKey,
        creator: new PublicKey(launch.creatorWallet), automation: true, recipientOwner: vault, withdrawalId: randomBytes(32),
        category: 0, beneficiary: 1, amount: pay, holderAmount: 0n, agency }));
    await signTransaction(transaction, [keeper]);
    const signature = bs58.encode(transaction.signature);
    const journaled = await store.update(state => {
      if (open(state, mint)) return false;
      (state[PAIRED_X_CLAIMS] ||= {})[signature] = { signature, mint, quoteMint, wallet, xUserId: String(xUserId), amount: String(pay),
        vault: vault.toBase58(), status: 'signed', lastValidBlockHeight: latest.lastValidBlockHeight, startedAt: new Date(now()).toISOString() };
      return true;
    });
    if (!journaled) throw Object.assign(new Error('Another X claim for this coin is in progress.'), { status: 409 });
    try { await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false, maxRetries: 2 }); }
    catch (error) {
      // Preflight rejected it, so it never reached the network: close the row and report.
      if (/simulation|preflight/i.test(String(error?.message))) { await set(signature, { status: 'failed', reason: String(error.message).slice(0, 300) }); throw error; }
    }
    return claimPairedXReward({ connection, programId, keeper, launch, quoteMint, wallet, xUserId, amount: 0, store, scheduler, rewardStore, now, maxPolls, pollMs, sleep });
  }
  // Funded: the scheduler pays the wallet chosen when the claim started.
  const schedule = await scheduler.recordDirectFunded({ kind: 'x', id: `paired:${row.signature}`, mint, recipient: row.wallet, asset: quoteMint,
    amount: row.amount, fundingSignature: row.signature, balanceDeltaVerified: true, fundedAt: row.fundedAt });
  await scheduler.execute(Math.floor(now() / 1000), [schedule.id]);
  const payment = (await rewardStore.read()).schedules?.[schedule.id]?.payments?.[row.wallet];
  if (payment?.status === 'paid' && payment.finalized && payment.balanceDeltaVerified) {
    await set(row.signature, { status: 'paid', paidAt: new Date(now()).toISOString(), payoutSignature: payment.signature || null });
    return { status: 'paid', signature: payment.signature || row.signature, amount: row.amount, wallet: row.wallet };
  }
  return { status: 'verification-pending', signature: row.signature, amount: row.amount, wallet: row.wallet };
}
