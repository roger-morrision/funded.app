import bs58 from 'bs58';
import { signTransaction } from './transaction-signing.mjs';
import { PAIRED_X_CLAIMS } from './paired-token-claims.mjs';

// A pair-token X reward is paid in two steps, like the SOL one: the X share of the coin's
// creator-directed budget moves into the coin's reward vault (category 0, beneficiary 1,
// no holder part, so the program books it as the X share), then the reward scheduler pays
// the X owner's wallet from the vault. The receiving wallet signs and pays the network fee
// for the first step; the app pays the scheduler's payment. The funding signature is
// journaled before broadcast, and a later claim finishes a signed or funded row first.
export const openPairedXClaim = (state, mint) => Object.values(state[PAIRED_X_CLAIMS] || {})
  .find(row => row?.mint === mint && ['signed', 'funded'].includes(row.status)) || null;

async function finality(connection, row) {
  const status = (await connection.getSignatureStatuses([row.signature], { searchTransactionHistory: true }))?.value?.[0];
  if (status?.err) return 'failed';
  if (status?.confirmationStatus === 'finalized') return 'finalized';
  if (!status && row.lastValidBlockHeight && await connection.getBlockHeight('finalized') > row.lastValidBlockHeight) return 'dropped';
  return 'pending';
}

// `transaction` is the wallet-signed funding transaction already checked against `built`
// (see paired-token-wallet-claims.mjs); it is needed only when no claim is open.
export async function claimPairedXReward({ connection, keeper, mint, quoteMint, wallet, xUserId, transaction = null, built = null,
  lastValidBlockHeight = null, store, scheduler, rewardStore, now = () => Date.now(), maxPolls = 60, pollMs = 1000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), sign = signTransaction }) {
  const set = (signature, change) => store.update(state => {
    const row = state[PAIRED_X_CLAIMS]?.[signature];
    if (!row) throw new Error('Paired X claim journal row is missing.');
    return state[PAIRED_X_CLAIMS][signature] = { ...row, ...change };
  });
  let row = openPairedXClaim(await store.read(), mint);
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
    if (!transaction || !built) return { status: 'needs-wallet-signature' };
    if (built.amount <= 0n) throw Object.assign(new Error('No unclaimed X reward remains for this coin.'), { status: 409 });
    await sign(transaction, [keeper], { mode: 'partial' });
    const signature = bs58.encode(transaction.signature);
    const journaled = await store.update(state => {
      if (openPairedXClaim(state, mint)) return false;
      (state[PAIRED_X_CLAIMS] ||= {})[signature] = { signature, mint, quoteMint, wallet, xUserId: String(xUserId), amount: String(built.amount),
        vault: built.owner.toBase58(), status: 'signed', lastValidBlockHeight, startedAt: new Date(now()).toISOString() };
      return true;
    });
    if (!journaled) throw Object.assign(new Error('Another X claim for this coin is in progress.'), { status: 409 });
    try { await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false, maxRetries: 2 }); }
    catch (error) {
      // Preflight rejected it, so it never reached the network: close the row and report.
      if (/simulation|preflight/i.test(String(error?.message))) { await set(signature, { status: 'failed', reason: String(error.message).slice(0, 300) }); throw error; }
    }
    return claimPairedXReward({ connection, keeper, mint, quoteMint, wallet, xUserId, store, scheduler, rewardStore, now, maxPolls, pollMs, sleep, sign });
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
