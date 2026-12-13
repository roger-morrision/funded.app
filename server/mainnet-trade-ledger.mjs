import {PublicKey} from '@solana/web3.js';
import {SharedRpcConnection} from './rpc-connection.mjs';
import {SOLANA_GENESIS,requireSolanaCluster} from '../solana-network.js';
import {publishLiveTrade} from './live/invalidation.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

// Mainnet trader ranking from on-chain evidence. Every trade placed on
// richpad.fun pays the app fee to the fee wallet in the same transaction, so the
// fee wallet's finalized history lists every app trade. A transaction counts as
// a trade when the fee payer (the trader) sent the fee and exactly one token
// balance of theirs changed. SOL volume = fee / fee rate.
const WSOL = 'So11111111111111111111111111111111111111112';
const KEEP_MS = 72 * 3600_000;

export function feeTradeFromTransaction(tx, { feeOwner, signature, feeBps = 100 }) {
  if (!tx || tx.meta?.err !== null || !Number.isSafeInteger(tx.blockTime)) return null;
  const message = tx.transaction?.message;
  const keys = (message?.accountKeys || []).map(key => String(key?.pubkey ?? key));
  const wallet = keys[0];
  if (!wallet) return null;
  const instructions = [...(message.instructions || []), ...(tx.meta.innerInstructions || []).flatMap(row => row.instructions || [])];
  let fee = 0n;
  for (const ix of instructions) {
    const info = ix?.parsed?.info;
    if (ix?.program === 'system' && ['transfer', 'transferWithSeed'].includes(ix.parsed?.type) && info?.destination === feeOwner && info.source === wallet)
      fee += BigInt(info.lamports || 0);
  }
  if (fee <= 0n) return null;
  const deltas = new Map();
  for (const [rows, sign] of [[tx.meta.preTokenBalances || [], -1n], [tx.meta.postTokenBalances || [], 1n]])
    for (const row of rows) if (row.owner === wallet && /^\d+$/.test(String(row.uiTokenAmount?.amount)))
      deltas.set(row.mint, (deltas.get(row.mint) || 0n) + sign * BigInt(row.uiTokenAmount.amount));
  const tokens = [...deltas].filter(([mint, delta]) => mint !== WSOL && delta !== 0n);
  if (tokens.length !== 1) return null;
  const [mint, delta] = tokens[0];
  return { signature, wallet, mint, side: delta > 0n ? 'buy' : 'sell', feeLamports: String(fee),
    volumeLamports: String(fee * 10_000n / BigInt(feeBps)), blockTime: tx.blockTime, slot: tx.slot };
}

export function rankLedgerTraders(trades, { sinceSeconds, limit = 100 } = {}) {
  const wallets = new Map(), mints = new Set();
  for (const trade of trades) {
    if (!(trade.blockTime >= sinceSeconds)) continue;
    mints.add(trade.mint);
    const row = wallets.get(trade.wallet) || { wallet: trade.wallet, tradeCount: 0, buyCount: 0, sellCount: 0, volumeLamports: 0n, tokens: new Set(), latestSignature: '', latestBlockTime: 0 };
    row.tradeCount += 1; row[trade.side === 'buy' ? 'buyCount' : 'sellCount'] += 1;
    row.volumeLamports += BigInt(trade.volumeLamports); row.tokens.add(trade.mint);
    if (trade.blockTime > row.latestBlockTime) { row.latestBlockTime = trade.blockTime; row.latestSignature = trade.signature; }
    wallets.set(trade.wallet, row);
  }
  const traders = [...wallets.values()]
    .sort((a, b) => a.volumeLamports === b.volumeLamports ? b.tradeCount - a.tradeCount || a.wallet.localeCompare(b.wallet) : a.volumeLamports > b.volumeLamports ? -1 : 1)
    .slice(0, limit).map(row => ({ wallet: row.wallet, tradeCount: row.tradeCount, buyCount: row.buyCount, sellCount: row.sellCount, sampleCapped: false,
      volumeSol: Number(row.volumeLamports) / 1e9, tokenCount: row.tokens.size, latestSignature: row.latestSignature, latestBlockTime: row.latestBlockTime }));
  return { tokenCount: mints.size, traders };
}

export function createMainnetTradeLedger({ store, rpcUrl, feeOwner, feeBps = 100, now = Date.now, cluster='mainnet-beta', maxPagesPerSync=5,
  connectionFactory = url => new SharedRpcConnection(url, 'finalized'),
  runBackground = work => { void trackProcessOperation('mainnet-trade-ledger-refresh',work).catch(()=>{}); } }) {
  requireSolanaCluster(cluster);
  if(!Number.isInteger(maxPagesPerSync)||maxPagesPerSync<1||maxPagesPerSync>20)throw Error('Invalid trade scan page budget.');
  const owner = (() => { try { return new PublicKey(String(feeOwner || '')).toBase58(); } catch { return null; } })();
  let syncing = null, lastSync = 0, lastError = null,incomplete=false;
  async function syncOnce() {
    const connection = connectionFactory(rpcUrl);
    const state = await store.read();
    const cutoff = (now() - KEEP_MS) / 1000;
    const prior=state.mainnetTradeCursor?.fee||{};
    const identity=`${SOLANA_GENESIS[cluster]}:${owner}`;
    if(prior.identity&&prior.identity!==identity)throw Error('Trade ledger identity mismatch.');
    // A completed discovery pass can still have unavailable transactions.
    // Continue discovering above its head while retrying those older signatures.
    const scan=prior.scan&&!prior.scan.complete?{...prior.scan}:{top:null,before:null,boundary:prior.scan?.top||prior.newest||null,complete:false};
    const pending={...prior.pending};
    let before=scan.before;
    for (let page = 0; page < maxPagesPerSync && !scan.complete && Object.keys(pending).length<5000; page += 1) {
      const rows = await connection.getSignaturesForAddress(new PublicKey(owner), { limit: 200, ...(before ? { before } : {}) }, 'finalized');
      if (!rows.length) {scan.complete=true;break;}
      scan.top ||= rows[0].signature;
      for (const row of rows) {
        if (row.signature === scan.boundary || (Number.isFinite(row.blockTime) && row.blockTime < cutoff)) { scan.complete = true; break; }
        if (!row.err && !state.mainnetTrades?.[row.signature]) pending[row.signature]||={blockTime:row.blockTime??null,attempts:0};
      }
      before = scan.before = rows.at(-1).signature;
      if (rows.length < 200) scan.complete=true;
    }
    // Discovery must be durable before fetching transactions. A restart can safely
    // repeat a fetch, but must never forget a signature or skip an unfinished page.
    await store.update(state=>{
      const cursor=state.mainnetTradeCursor||={};
      cursor.fee={...prior,identity,cluster,pending,scan};
    });
    const trades = [];
    const completed=[];
    const fresh=Object.keys(pending).sort((a,b)=>(pending[a].attempts||0)-(pending[b].attempts||0)).slice(0,1000);
    for (let index = 0; index < fresh.length; index += 5) {
      const batch = await Promise.all(fresh.slice(index, index + 5).map(signature =>
        connection.getParsedTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 1 })
          .then(tx => {
            if(!tx?.meta||!Object.hasOwn(tx.meta,'err')||!tx.transaction?.message)return null;
            const blockTime=Number.isSafeInteger(tx.blockTime)?tx.blockTime:pending[signature].blockTime;
            if(!Number.isSafeInteger(blockTime))return null;
            completed.push(signature);return feeTradeFromTransaction({...tx,blockTime}, { feeOwner: owner, signature, feeBps });
          }).catch(() => null)));
      trades.push(...batch.filter(Boolean));
    }
    await store.update(state => {
      const current = state.mainnetTrades ||= {};
      for (const trade of trades) current[trade.signature] = trade;
      for (const [signature, trade] of Object.entries(current)) if (trade.blockTime < cutoff) delete current[signature];
      const cursor = state.mainnetTradeCursor ||= {};
      const fee=cursor.fee;
      for(const signature of fresh)if(fee.pending[signature])fee.pending[signature].attempts++;
      for(const signature of completed)delete fee.pending[signature];
      fee.indexedAt=now();
      if(trades.length)fee.sourceSlot=Math.max(fee.sourceSlot||0,...trades.map(trade=>trade.slot||0));
      if(scan.complete&&!Object.keys(fee.pending).length){
        fee.newest=scan.top||prior.scan?.top||prior.newest||null;fee.scan=null;fee.syncedAt=new Date(now()).toISOString();
      }
      incomplete=Boolean(fee.scan)||Object.keys(fee.pending).length>0;
    });
    for(const trade of trades)publishLiveTrade(trade.mint,{cluster,sourceSlot:trade.slot,commitment:'finalized',observedAt:now(),indexedAt:now(),source:'trade-ledger'});
    lastSync = now(); lastError = null;
  }
  async function sync({ maxAgeMs = 60_000 } = {}) {
    if (!owner) throw Object.assign(new Error('The trade fee wallet is not configured.'), { statusCode: 503 });
    if (now() - lastSync < (incomplete?Math.min(maxAgeMs,1000):maxAgeMs)) return;
    syncing ||= syncOnce().catch(error => { lastError = error; console.warn(JSON.stringify({ event: 'trade_ledger_sync_failed', message: String(error?.message || error).slice(0, 300) })); }).finally(() => { syncing = null; });
    return syncing;
  }
  async function board({ window = '24h' } = {}) {
    // Display reads use the persisted incremental ledger; indexing runs in background.
    runBackground(()=>sync().catch(()=>{}));
    const state = await store.read();
    const nowSeconds = Math.floor(now() / 1000);
    const sinceSeconds = window === 'today' ? Math.floor(Date.UTC(new Date(now()).getUTCFullYear(), new Date(now()).getUTCMonth(), new Date(now()).getUTCDate()) / 1000) : nowSeconds - 86400;
    const cursor=state.mainnetTradeCursor?.fee||{},pendingSignatures=Object.keys(cursor.pending||{}).length;
    return { window, sinceSeconds, syncedAt: cursor.syncedAt || null, stale: Boolean(lastError)||!lastSync||now()-lastSync>=60_000||pendingSignatures>0||Boolean(cursor.scan), refreshing:Boolean(syncing),
      pendingSignatures,catchingUp:Boolean(cursor.scan),freshness:{cluster,sourceSlot:cursor.sourceSlot??null,commitment:'finalized',indexedAt:cursor.indexedAt??null},
      checkedAt:new Date(now()).toISOString(), ...rankLedgerTraders(Object.values(state.mainnetTrades || {}), { sinceSeconds }) };
  }
  return { sync, board, configured: Boolean(owner) };
}
