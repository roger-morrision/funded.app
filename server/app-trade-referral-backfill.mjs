import { allocationAuditHash } from './allocation-audit-hash.mjs';
import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { assertRpcNetwork } from '../solana-network.js';
import {selectDevnetGenerationAdmission} from './devnet-generation-admission.mjs';

export const appTradeReferralQuoteHash = allocationAuditHash;
const times = quote => {
  const start = Date.parse(quote.createdAt), end = Date.parse(quote.expiresAt);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start)
    throw Error('Trading-fee referral quote coverage has invalid time bounds.');
  return { start: Math.floor((start - 1000) / 1000), end: Math.ceil(end / 1000) };
};

export function assertAppTradeReferralCoverage({ state, window, cluster }) {
  let quotes = 0;
  for (const quote of Object.values(state.appTradeReferralQuotes || {})) {
    if (quote.cluster !== cluster || !quote.upline?.length) continue;
    const bounds = times(quote);
    if (bounds.start >= window.end || bounds.end < window.start) continue;
    quotes++;
    const hash = appTradeReferralQuoteHash(quote), receipt = state.appTradeReferralReceipts?.[quote.id];
    if (receipt?.finalized === true && receipt.quote && appTradeReferralQuoteHash(receipt.quote) === hash) continue;
    const scan = state.appTradeReferralScans?.[quote.id];
    if (scan?.status !== 'complete' || scan.quoteHash !== hash || !Number.isSafeInteger(scan.throughBlockTime)
      || !Number.isSafeInteger(scan.cutoffSlot) || scan.cutoffSlot < 1 || scan.throughBlockTime < bounds.end)
      throw Error('App trading-fee referral coverage is still indexing.');
  }
  return { complete: true, quotes };
}

function matchesMemo(transaction, quoteId) {
  const message = transaction.transaction.message;
  const keys = [...(message.accountKeys || message.staticAccountKeys || []),
    ...(transaction.meta.loadedAddresses?.writable || []), ...(transaction.meta.loadedAddresses?.readonly || [])]
    .map(value => String(value.pubkey || value));
  return (message.instructions || message.compiledInstructions || []).some(ix => {
    if (keys[ix.programIdIndex] !== 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') return false;
    const data = typeof ix.data === 'string' ? bs58.decode(ix.data) : ix.data;
    return Buffer.from(data || []).toString('utf8') === `app-trade-referrals:${quoteId}`;
  });
}

// Read-only chain backfill, plus recording independently verified receipts. Never
// signs. A browser hint is optional; incomplete RPC history cannot become zero fees.
export function createAppTradeReferralBackfill({ store, connection, service, cluster, enabled = false,
  maxQuotes = 4, pageSize = 50, maxReceipts = 8, logger = console, now = Date.now, scheduleInterval = setInterval,generation }) {
  let running = false, timer;
  const lifecycle=createWorkerLifecycle({name:'app-trade-referral-backfill',group:'maintenance',scheduleInterval});
  const rpc = () => typeof connection === 'function' ? connection() : connection;
  async function work() {
    if (running || !enabled || cluster !== 'devnet') return;
    running = true;
    try {
      const state = await store.read();
      const selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();}
      const all=Object.values(state.appTradeReferralQuotes||{}),eligible=selected?await selected.filterTradeQuotes(all):all;
      const pending = eligible.filter(quote => quote.cluster === cluster
        && state.appTradeReferralReceipts?.[quote.id]?.finalized !== true
        && (state.appTradeReferralScans?.[quote.id]?.status !== 'complete'
          || state.appTradeReferralScans[quote.id].quoteHash !== appTradeReferralQuoteHash(quote)))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).slice(0, maxQuotes);
      if (!pending.length) return;
      const client = rpc(); await assertRpcNetwork(client, cluster);
      const slot = await client.getSlot('finalized'), at = await client.getBlockTime(slot);
      if (!Number.isSafeInteger(at)) throw Error('Finalized referral scan cutoff is unavailable.');
      for (const quote of pending) {
        const bounds = times(quote);
        if (at < bounds.end) continue;
        const hash = appTradeReferralQuoteHash(quote), saved = state.appTradeReferralScans?.[quote.id];
        const job = saved?.quoteHash === hash ? structuredClone(saved)
          : { quoteId: quote.id, quoteHash: hash, status: 'indexing', before: null, pending: [], previousSlot: Number.MAX_SAFE_INTEGER, pages: 0 };
        if (!job.pending.length) {
          if (job.pages >= 100) throw Error('Referral scan needs expanded reviewed history coverage.');
          const refs = await client.getSignaturesForAddress(new PublicKey(quote.trader),
            { limit: pageSize, ...(job.before ? { before: job.before } : {}) }, 'finalized');
          if (!Array.isArray(refs) || refs.length > pageSize) throw Error('Referral signature page is incomplete.');
          const seen = new Set();
          for (const row of refs) {
            if (seen.has(row.signature) || row.signature === job.before || row.confirmationStatus !== 'finalized'
              || !Number.isSafeInteger(row.slot) || row.slot > job.previousSlot || !Number.isSafeInteger(row.blockTime))
              throw Error('Referral signature history has an ordering or finality gap.');
            seen.add(row.signature); job.previousSlot = row.slot;
          }
          job.pending = refs; job.pages++;
          job.endAfterPage = refs.length < pageSize || refs.some(row => row.blockTime < bounds.start);
          job.nextBefore = refs.at(-1)?.signature || job.before;
        }
        let reads = 0, found = false;
        while (job.pending.length) {
          const row = job.pending[0];
          if (row.err || row.blockTime < bounds.start || row.blockTime > bounds.end) { job.pending.shift(); continue; }
          if (reads >= maxReceipts) break;
          const transaction = await client.getTransaction(row.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 1 }); reads++;
          if (!transaction || transaction.slot !== row.slot || transaction.blockTime !== row.blockTime
            || transaction.transaction?.signatures?.[0] !== row.signature || transaction.meta?.err !== null)
            throw Error('Finalized referral scan receipt is unavailable or changed.');
          if (matchesMemo(transaction, quote.id)) {
            try { await service.record({ quoteId: quote.id, signature: row.signature }); found = true; }
            catch (error) {
              // A successful memo-only transaction is not a funded trade. Only
              // definite semantic rejection advances; RPC gaps remain pending.
              if (error.code !== 'INVALID_APP_TRADE_REFERRAL_RECEIPT') throw error;
            }
          }
          job.pending.shift();
        }
        if (found || !job.pending.length && job.endAfterPage) job.status = 'complete';
        if (!job.pending.length) job.before = job.nextBefore;
        Object.assign(job, { cutoffSlot: slot, throughBlockTime: at, checkedAt: new Date(now()).toISOString() });
        await store.update(current => { current.appTradeReferralScans ||= {}; current.appTradeReferralScans[quote.id] = job; });
      }
    } catch { logger.error(JSON.stringify({ event: 'app_trade_referral_backfill_incomplete' })); }
    finally { running = false; }
  }
  const tick=()=>lifecycle.run(work);
  return { tick, start() { if (lifecycle.stopped || !enabled || cluster !== 'devnet' || timer) return; timer = lifecycle.interval(work,5000); timer.unref?.(); void tick().catch(()=>{}); },
    stop:lifecycle.stop,drain:lifecycle.drain };
}
