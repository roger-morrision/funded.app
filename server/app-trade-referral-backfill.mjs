import {completePrivateTradeScan} from './trade-referral-scan-coverage.mjs';
import { allocationAuditHash } from './allocation-audit-hash.mjs';
import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {NATIVE_MINT,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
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

function rawMessage(transaction) {
  const message=transaction.transaction.message,loaded=transaction.meta.loadedAddresses;
  const keys=[...(message.accountKeys||message.staticAccountKeys||[]),...(loaded?.writable||[]),...(loaded?.readonly||[])].map(key=>String(key.pubkey||key));
  return {keys,instructions:message.compiledInstructions||message.instructions,lookups:message.addressTableLookups||[]};
}

function matchesMemo({keys,instructions}, quoteId) {
  return (instructions||[]).some(ix => {
    if (keys[ix.programIdIndex] !== 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') return false;
    const data = typeof ix.data === 'string' ? bs58.decode(ix.data) : ix.data;
    return Buffer.from(data || []).toString('utf8') === `app-trade-referrals:${quoteId}`;
  });
}

// A parsed RPC error alone cannot establish that a matching memo was unfunded.
function excludesFunding({keys},meta,quote){
  if(!keys.includes(String(PUMP_PROGRAM_ID))&&!keys.includes(String(PUMP_AMM_PROGRAM_ID)))return true;
  const mint=new PublicKey(quote.quoteMint),native=mint.equals(NATIVE_MINT);
  for(const [owner,expected] of [[quote.treasury,quote.treasuryRaw],[quote.referralVault,quote.referralRaw]]){
    if(BigInt(expected)===0n)continue;
    const account=native?owner:String(getAssociatedTokenAddressSync(mint,new PublicKey(owner),true,new PublicKey(quote.quoteTokenProgram)));
    const index=keys.indexOf(account);
    if(index<0)return true;
    if(native){
      const before=meta.preBalances?.[index],after=meta.postBalances?.[index];
      if(Number.isSafeInteger(before)&&Number.isSafeInteger(after)&&BigInt(after)-BigInt(before)!==BigInt(expected))return true;
    }else{
      const amount=rows=>rows?.find(row=>row.accountIndex===index&&row.owner===owner&&row.mint===quote.quoteMint
        &&row.uiTokenAmount?.decimals===quote.quoteDecimals)?.uiTokenAmount?.amount;
      const before=amount(meta.preTokenBalances),after=amount(meta.postTokenBalances);
      if(typeof before==='string'&&typeof after==='string'&&BigInt(after)-BigInt(before)!==BigInt(expected))return true;
    }
  }
  return false;
}

// Read-only chain backfill, plus recording independently verified receipts. Never
// signs. A browser hint is optional; incomplete RPC history cannot become zero fees.
export function createAppTradeReferralBackfill({ store, connection, service, cluster, enabled = false,
  maxQuotes = 4, pageSize = 50, maxReceipts = 8, logger = console, now = Date.now, scheduleInterval = setInterval,generation, privateScanner }) {
  let running = false, timer, lastQuote;
  const lifecycle=createWorkerLifecycle({name:'app-trade-referral-backfill',group:'maintenance',scheduleInterval});
  const rpc = () => typeof connection === 'function' ? connection() : connection;
  async function work() {
    if (running || !enabled || cluster !== 'devnet') return;
    running = true;
    try {
      if(privateScanner)await privateScanner.assertCurrent();
      const state = await store.read();
      const selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();}
      const all=Object.values(state.appTradeReferralQuotes||{}),eligible=selected?await selected.filterTradeQuotes(all):all;
      const pending = eligible.filter(quote => quote.cluster === cluster
        && state.appTradeReferralReceipts?.[quote.id]?.finalized !== true
        && (privateScanner?!completePrivateTradeScan(quote,state.appTradeReferralScans?.[quote.id]):
          state.appTradeReferralScans?.[quote.id]?.status !== 'complete'||state.appTradeReferralScans[quote.id].quoteHash !== appTradeReferralQuoteHash(quote)))
        .sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)||(privateScanner?a.id.localeCompare(b.id):0));
      if (!pending.length) return;
      const client = rpc(); await assertRpcNetwork(client, cluster);
      const slot = await client.getSlot('finalized'), at = await client.getBlockTime(slot);
      if (!Number.isSafeInteger(at)) throw Error('Finalized referral scan cutoff is unavailable.');
      const start=privateScanner?(pending.findIndex(quote=>quote.id===lastQuote)+1)%pending.length:0;
      const batch=pending.slice(start,start+maxQuotes);
      if(privateScanner)batch.push(...pending.slice(0,Math.min(start,maxQuotes-batch.length)));
      let remaining=maxReceipts;
      for (const quote of batch) {
       if(privateScanner&&!remaining)break;
       if(privateScanner)lastQuote=quote.id;
       try {
        const bounds = times(quote);
        if (privateScanner){
          if(!Number.isSafeInteger(slot)||slot<=quote.nativePreparationSlot||at<=bounds.end)continue;
        }else if (at < bounds.end) continue;
        const hash = appTradeReferralQuoteHash(quote), saved = state.appTradeReferralScans?.[quote.id];
        const job = saved?.quoteHash === hash ? structuredClone(saved)
          : { quoteId: quote.id, quoteHash: hash, status: 'indexing', before: null, pending: [], previousSlot: Number.MAX_SAFE_INTEGER, pages: 0 };
        if(privateScanner){
          job.generationIdentityDigest=quote.generationBinding.generationIdentityDigest;
          job.cutoffSlot??=slot;
          job.throughBlockTime??=at;
          if(slot<job.cutoffSlot)throw Error('Finalized referral scan cutoff regressed.');
          await privateScanner.assertArchive(quote);
        }
        if (!job.pending.length) {
          if (job.pages >= 100) throw Error('Referral scan needs expanded reviewed history coverage.');
          const refs = await client.getSignaturesForAddress(new PublicKey(quote.trader),
            { limit: pageSize, ...(privateScanner?{minContextSlot:job.cutoffSlot}:{}), ...(job.before ? { before: job.before } : {}) }, 'finalized');
          if (!Array.isArray(refs) || refs.length > pageSize) throw Error('Referral signature page is incomplete.');
          const seen = new Set();
          for (const row of refs) {
            if (privateScanner && (typeof row.signature!=='string'||bs58.decode(row.signature).length!==64||row.slot<1||row.blockTime<0
              ||row.err!==null&&typeof row.err!=='string'&&(!row.err||typeof row.err!=='object'||Array.isArray(row.err))))
              throw Error('Finalized referral signature evidence is unavailable.');
            if (seen.has(row.signature) || row.signature === job.before || row.confirmationStatus !== 'finalized'
              || !Number.isSafeInteger(row.slot) || row.slot > job.previousSlot || !Number.isSafeInteger(row.blockTime))
              throw Error('Referral signature history has an ordering or finality gap.');
            seen.add(row.signature); job.previousSlot = row.slot;
          }
          job.pending = refs; job.pages++;
          job.endAfterPage = refs.length < pageSize || refs.some(row => privateScanner?row.slot<=quote.nativePreparationSlot:row.blockTime < bounds.start);
          job.nextBefore = refs.at(-1)?.signature || job.before;
        }
        let reads = 0, found = false;
        while (job.pending.length) {
          const row = job.pending[0];
          if (row.err || privateScanner && row.slot<=quote.nativePreparationSlot || row.blockTime < bounds.start || row.blockTime > bounds.end) { job.pending.shift(); continue; }
          if (reads >= maxReceipts || privateScanner && !remaining) break;
          reads++;remaining--;
          const transaction = await client.getTransaction(row.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 1 });
          if (!transaction || transaction.slot !== row.slot || transaction.blockTime !== row.blockTime
            || transaction.transaction?.signatures?.[0] !== row.signature || transaction.meta?.err !== null)
            throw Error('Finalized referral scan receipt is unavailable or changed.');
          const message=rawMessage(transaction);
          if (privateScanner){
            const {instructions,keys,lookups}=message;
            const loaded=transaction.meta.loadedAddresses;
            if(!keys.includes(quote.trader)||!Array.isArray(instructions)
              ||[transaction.meta.preBalances,transaction.meta.postBalances].some(values=>!Array.isArray(values)||values.length!==keys.length)
              ||instructions.some(ix=>!Number.isInteger(ix.programIdIndex)||!keys[ix.programIdIndex]||ix.data==null)
              ||lookups.length&&['writable','readonly'].some(kind=>loaded?.[kind]?.length!==lookups.reduce((n,table)=>n+table[kind+'Indexes'].length,0)))
              throw Error('Finalized referral message is incomplete.');
          }
          if (matchesMemo(message, quote.id)) {
            if(privateScanner)await privateScanner.assertCurrent();
            try { await service.record({ quoteId: quote.id, signature: row.signature }); found = true; }
            catch (error) {
              // A successful memo-only transaction is not a funded trade. Only
              // definite semantic rejection advances; RPC gaps remain pending.
              if (error.code !== 'INVALID_APP_TRADE_REFERRAL_RECEIPT' || privateScanner&&!excludesFunding(message,transaction.meta,quote)) throw error;
            }
          }
          job.pending.shift();
        }
        if (found || !job.pending.length && job.endAfterPage) job.status = 'complete';
        if (!job.pending.length) job.before = job.nextBefore;
        job.checkedAt=new Date(now()).toISOString();
        if(privateScanner){
          job.firstAvailableBlock=await privateScanner.assertArchive(quote);
          await privateScanner.checkpoint(quote,saved,job);
          continue;
        }
        Object.assign(job, { cutoffSlot: slot, throughBlockTime: at });
        await store.update(current => { current.appTradeReferralScans ||= {}; current.appTradeReferralScans[quote.id] = job; });
       }catch(error){
         if(!privateScanner)throw error;
         logger.error(JSON.stringify({event:'app_trade_referral_backfill_incomplete'}));
       }
      }
    } catch { logger.error(JSON.stringify({ event: 'app_trade_referral_backfill_incomplete' })); }
    finally { running = false; }
  }
  const tick=()=>lifecycle.run(work);
  return { tick, start() { if (lifecycle.stopped || !enabled || cluster !== 'devnet' || timer) return; timer = lifecycle.interval(work,5000); timer.unref?.(); void tick().catch(()=>{}); },
    stop:lifecycle.stop,drain:lifecycle.drain };
}
