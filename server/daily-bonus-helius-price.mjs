import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { trackProcessOperation } from './process-lifecycle.mjs';

// Pyth Core push accounts, shard 0, on Solana Mainnet. Helius supplies the
// immutable transaction history; the Pyth program verifies the price update.
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const PYTH_PUSH = 'pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT';
const PYTH_RECEIVER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
const UPDATE_DISCRIMINATOR = createHash('sha256').update('global:update_price_feed').digest().subarray(0, 8);
export const BONUS_USD_FEEDS = Object.freeze({
  SOL: Object.freeze({ account:'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
    id:'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d' }),
  USDC: Object.freeze({ account:'Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX',
    id:'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a' }),
});

export const MAINNET_PYTH_SOURCE = 'helius-finalized-pyth-mainnet-v1';
export const DEVNET_PYTH_SOURCE = 'devnet-finalized-pyth-block-v1';
// The Devnet source is QA-only evidence: it is accepted solely when the caller's cluster is Devnet.
export function bonusUsdMicros({ asset, amountRaw, decimals, tradeTime, priceEvidence, cluster }) {
  const feed = BONUS_USD_FEEDS[asset];
  if (!feed || !/^(0|[1-9]\d*)$/.test(String(amountRaw))
    || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18
    || !Number.isSafeInteger(tradeTime) || !(priceEvidence?.source === MAINNET_PYTH_SOURCE || (cluster === 'devnet' && priceEvidence?.source === DEVNET_PYTH_SOURCE))
    || priceEvidence.feedAccount !== feed.account || priceEvidence.feedId !== feed.id
    || !Number.isSafeInteger(priceEvidence.blockTime) || priceEvidence.blockTime >= tradeTime
    || !Number.isSafeInteger(priceEvidence.publishTime) || priceEvidence.publishTime > priceEvidence.blockTime
    || tradeTime - priceEvidence.publishTime > 120
    || !Number.isSafeInteger(priceEvidence.exponent) || priceEvidence.exponent < -12 || priceEvidence.exponent > 0
    || !/^[1-9]\d*$/.test(String(priceEvidence.price)))
    throw new Error('Daily bonus USD score lacks a matching finalized historical price.');
  const numerator = BigInt(amountRaw) * BigInt(priceEvidence.price) * 1_000_000n;
  const denominator = 10n ** BigInt(decimals - priceEvidence.exponent);
  return String(numerator / denominator);
}

function keysOf(transaction) {
  const message = transaction?.transaction?.message;
  if (!message || !Array.isArray(message.accountKeys)) return null;
  return [...message.accountKeys, ...(transaction.meta?.loadedAddresses?.writable || []),
    ...(transaction.meta?.loadedAddresses?.readonly || [])].map(key => typeof key === 'string' ? key : key?.pubkey);
}

export function decodeFinalizedPythUpdate(transaction, { signature, account, id, beforeTime, maxAgeSeconds = 120,
  maxConfidenceBps = 100, source = MAINNET_PYTH_SOURCE }) {
  if (!transaction || transaction.meta?.err !== null || transaction.transaction?.signatures?.[0] !== signature
    || !Number.isSafeInteger(transaction.slot) || !Number.isSafeInteger(transaction.blockTime)
    || transaction.blockTime >= beforeTime || beforeTime - transaction.blockTime > maxAgeSeconds)
    return null;
  const keys = keysOf(transaction);
  if (!keys) return null;
  for (const [instructionIndex, ix] of (transaction.transaction.message.instructions || []).entries()) {
    if (keys[ix.programIdIndex] !== PYTH_PUSH || keys[ix.accounts?.[1]] !== PYTH_RECEIVER
      || keys[ix.accounts?.[5]] !== account || typeof ix.data !== 'string') continue;
    let data;
    try { data = Buffer.from(bs58.decode(ix.data)); } catch { continue; }
    // Pyth's update_price_feed instruction carries a big-endian PythNet
    // PriceFeedMessage inside a Borsh length-prefixed Merkle price update.
    if (data.length < 101 || !data.subarray(0, 8).equals(UPDATE_DISCRIMINATOR)
      || data.readUInt32LE(8) !== 85 || data[12] !== 0
      || data.subarray(13, 45).toString('hex') !== id) continue;
    const price = data.readBigInt64BE(45), conf = data.readBigUInt64BE(53), exponent = data.readInt32BE(61);
    const publishTime = Number(data.readBigInt64BE(65)), previousPublishTime = Number(data.readBigInt64BE(73));
    if (price <= 0n || exponent < -12 || exponent > 0 || !Number.isSafeInteger(publishTime)
      || !Number.isSafeInteger(previousPublishTime) || previousPublishTime > publishTime
      || publishTime > transaction.blockTime || beforeTime - publishTime > maxAgeSeconds
      || conf * 10_000n > price * BigInt(maxConfidenceBps)) continue;
    return { signature, slot:transaction.slot, blockTime:transaction.blockTime, instructionIndex,
      feedAccount:account, feedId:id, price:String(price), confidence:String(conf), exponent,
      publishTime, previousPublishTime, messageSha256:createHash('sha256').update(data.subarray(12, 97)).digest('hex'),
      source };
  }
  return null;
}

async function priceReadWithin(signal,read){
  signal.throwIfAborted();let rejectAbort;
  const aborted=new Promise((_,reject)=>{rejectAbort=()=>reject(signal.reason);signal.addEventListener('abort',rejectAbort,{once:true});});
  try{
    const raw=Promise.resolve().then(()=>{signal.throwIfAborted();return read();});
    const value=await Promise.race([raw,aborted]);
    signal.throwIfAborted();return value;
  }finally{signal.removeEventListener('abort',rejectAbort);}
}
async function waitForPriceRead(milliseconds,signal){
  let timer;
  try{await priceReadWithin(signal,()=>new Promise(resolve=>{timer=setTimeout(resolve,milliseconds);}));}
  finally{clearTimeout(timer);}
}

const RPC_METHODS=new Set(['getGenesisHash','getTransactionsForAddress','getTransaction','getSignatureStatuses']);
const MAX_DIAGNOSTIC_MS=2_147_483_647;
function priceRpcDiagnostics(value){
  const result={};
  if(RPC_METHODS.has(value?.method))result.method=value.method;
  if(Number.isSafeInteger(value?.httpStatus)&&value.httpStatus>=100&&value.httpStatus<=599)result.httpStatus=value.httpStatus;
  if(Number.isSafeInteger(value?.rpcCode))result.rpcCode=value.rpcCode;
  if(Number.isSafeInteger(value?.attempts)&&value.attempts>=0&&value.attempts<=4)result.attempts=value.attempts;
  for(const field of ['elapsedMs','cooldownRemainingMs']){
    if(typeof value?.[field]==='number'&&value[field]>=0)
      result[field]=Math.min(MAX_DIAGNOSTIC_MS,Math.ceil(value[field]));
  }
  return result;
}
class HistoricalPriceRpcError extends Error{
  constructor(reason,diagnostics){
    const safe=priceRpcDiagnostics(diagnostics);
    const detail=reason==='http'?`HTTP ${safe.httpStatus}.`:reason==='rpc'?'returned an error.':
      reason==='deadline'?'deadline cannot accommodate the provider wait.':'request failed.';
    super(`Helius historical price RPC ${detail}`);
    this.name='HistoricalPriceRpcError';this.code='BONUS_PRICE_RPC_FAILED';
    this.diagnostics=Object.freeze(safe);
  }
}
// Rebuild the public projection, including through referral wrappers. Provider
// text and even a wrapper's message are deliberately not copied to status.
export function historicalPriceFailure(error){
  const seen=new Set();
  for(let depth=0;error&&depth<8&&!seen.has(error);depth++,error=error.cause){
    seen.add(error);
    if(error instanceof HistoricalPriceRpcError){
      return {reason:'Helius historical price RPC failed.',priceRpc:priceRpcDiagnostics(error.diagnostics)};
    }
  }
  return null;
}
function retryAfterMilliseconds(value,now){
  if(typeof value!=='string')return null;
  value=value.trim();
  // Do not let Date.parse reinterpret malformed delay-seconds as a date.
  if(/^\d+$/.test(value))return Number(value)*1000;
  // JavaScript dates omit leap seconds. Validate :59, then conservatively
  // advance the advertised instant by one second rather than ignoring :60.
  const leapSecond=/ \d{2}:\d{2}:60(?: GMT| \d{4})$/.test(value);
  if(leapSecond)value=value.replace(/:60(?= GMT$| \d{4}$)/,':59');
  const month='(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
  const time='(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d';
  const modern=new RegExp(`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \\d{2} ${month} \\d{4} ${time} GMT$`);
  const obsolete=new RegExp(`^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\\d{2})-(${month})-(\\d{2}) (${time}) GMT$`);
  const asctime=new RegExp(`^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (${month}) ( [1-9]|0[1-9]|[12]\\d|3[01]) (${time}) (\\d{4})$`);
  const old=obsolete.exec(value),ascii=asctime.exec(value);
  if(!modern.test(value)&&!old&&!ascii)return null;
  const asciiNormalized=ascii?`${ascii[1]}, ${ascii[3].trim().padStart(2,'0')} ${ascii[2]} ${ascii[5]} ${ascii[4]} GMT`:null;
  let timestamp=Date.parse(asciiNormalized||value);
  if(old){
    const currentYear=new Date(now).getUTCFullYear();
    let year=currentYear-currentYear%100+Number(old[4]);
    const dateForYear=()=>Date.parse(`${old[1].slice(0,3)}, ${old[2]} ${old[3]} ${year} ${old[5]} GMT`);
    timestamp=dateForYear();
    const futureLimit=new Date(now);futureLimit.setUTCFullYear(currentYear+50);
    if(timestamp>futureLimit.getTime()){year-=100;timestamp=dateForYear();}
  }
  if(!Number.isFinite(timestamp))return null;
  const canonical=new Date(timestamp).toUTCString();
  const normalized=old?`${old[1].slice(0,3)}, ${old[2]} ${old[3]} ${canonical.slice(12,16)} ${old[5]} GMT`:asciiNormalized||value;
  if(normalized!==canonical)return null;
  const delay=timestamp+(leapSecond?1000:0)-now;
  return delay>0?delay:null;
}

export function createHeliusBonusPriceReader({ rpcUrl, fetchImpl = globalThis.fetch, maxAgeSeconds = 120,
  maxPages = 5, pageSize = 100, minIntervalMs=250, max429Retries=3, retryBaseMs=1000, rpcTimeoutMs=20_000 } = {}) {
  const url = new URL(rpcUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'mainnet.helius-rpc.com' || url.username || url.password
    || !url.searchParams.get('api-key')) throw new Error('A private Helius Mainnet RPC URL is required.');
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1 || maxAgeSeconds > 600
    || !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 20
    || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
    || !Number.isSafeInteger(minIntervalMs)||minIntervalMs<0||minIntervalMs>10_000
    || !Number.isSafeInteger(max429Retries)||max429Retries<0||max429Retries>3
    || !Number.isSafeInteger(retryBaseMs)||retryBaseMs<1||retryBaseMs>10_000
    || !Number.isSafeInteger(rpcTimeoutMs)||rpcTimeoutMs<1||rpcTimeoutMs>30_000)
    throw new Error('Invalid historical price search bounds.');
  let networkChecked = false,queue=Promise.resolve(),notBefore=0;
  const rpc = async (method, params = [], signal) => {
    signal?.throwIfAborted();
    // One queue per reader prevents the transaction/status verification pair
    // from bursting the same private provider. Queueing, backoff and transport
    // share one bounded RPC deadline; cancellation never starts a queued read.
    const started=performance.now(),deadline=started+rpcTimeoutMs;
    const requestSignal=AbortSignal.any([AbortSignal.timeout(rpcTimeoutMs),...(signal?[signal]:[])]);
    let attempts=0,httpStatus,rpcCode;
    const failure=reason=>new HistoricalPriceRpcError(reason,{method,httpStatus,rpcCode,attempts,
      elapsedMs:performance.now()-started,cooldownRemainingMs:Math.max(0,notBefore-performance.now())});
    const active=()=>{
      requestSignal.throwIfAborted();
      if(performance.now()>=deadline)throw failure('deadline');
    };
    const wait=async milliseconds=>{
      const target=Math.max(performance.now()+milliseconds,notBefore);
      active();
      if(target>=deadline)throw failure('deadline');
      // Timers may wake early; a repeated monotonic check protects notBefore.
      while(performance.now()<target){await waitForPriceRead(Math.ceil(target-performance.now()),requestSignal);active();}
      active();
    };
    const sanitized=error=>{
      if(signal?.aborted)return signal.reason;
      return error instanceof HistoricalPriceRpcError?error:failure(requestSignal.aborted?'deadline':'transport');
    };
    // Race the caller against cancellation below. Keep the queue and lifecycle
    // attached to actual fetch/body completion even if the provider ignores abort.
    const task=trackProcessOperation('daily-bonus-price-request',()=>queue.then(async()=>{
      for(let attempt=0;attempt<=max429Retries;attempt++){
        await wait(minIntervalMs);active();attempts++;
        const response=await trackProcessOperation('daily-bonus-price-fetch',()=>{
          active();return fetchImpl(url,{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:requestSignal});
        });
        httpStatus=response.status;
        if(response.status===429){
          const delay=retryAfterMilliseconds(response.headers?.get('retry-after'),Date.now());
          if(delay!==null)notBefore=Math.max(notBefore,performance.now()+delay);
        }
        active();
        if(response.status===429&&attempt<max429Retries){
          if(typeof response.arrayBuffer==='function')await trackProcessOperation('daily-bonus-price-body',()=>response.arrayBuffer());
          await wait(retryBaseMs*2**attempt);continue;
        }
        if(!response.ok)throw failure('http');
        const body=await trackProcessOperation('daily-bonus-price-body',()=>response.json());
        active();
        if(body.error){rpcCode=body.error.code;throw failure('rpc');}
        return body.result;
      }
    }).catch(error=>{throw sanitized(error);}));
    queue=task.catch(()=>{});
    try{return await priceReadWithin(requestSignal,()=>task);}
    catch(error){throw sanitized(error);}
  };
  return async function read({ asset, beforeTime, signal }) {
    signal?.throwIfAborted();
    const feed = BONUS_USD_FEEDS[asset];
    if (!feed || !Number.isSafeInteger(beforeTime) || beforeTime <= maxAgeSeconds)
      throw new Error('Unsupported bonus price asset or timestamp.');
    if (!networkChecked) {
      if (await rpc('getGenesisHash',[],signal) !== MAINNET_GENESIS) throw new Error('Historical price RPC is not Solana Mainnet.');
      networkChecked = true;
    }
    let paginationToken;
    for (let page = 0; page < maxPages; page++) {
      const result = await rpc('getTransactionsForAddress', [feed.account, {
        transactionDetails:'full', sortOrder:'desc', limit:pageSize,
        ...(paginationToken ? { paginationToken } : {}),
        filters:{ status:'succeeded', blockTime:{ gte:beforeTime - maxAgeSeconds, lte:beforeTime - 1 } },
      }],signal);
      if (!Array.isArray(result?.data) || result.data.length > pageSize) throw new Error('Helius historical price page is invalid.');
      for (const item of result.data) {
        const signature = item.transaction?.signatures?.[0];
        if (!signature || !Number.isSafeInteger(item.slot) || !Number.isSafeInteger(item.blockTime)) continue;
        const provisional = decodeFinalizedPythUpdate(item, { signature, ...feed, beforeTime, maxAgeSeconds });
        if (!provisional) continue;
        const [transaction, statuses] = await Promise.all([
          rpc('getTransaction', [signature, { commitment:'finalized', encoding:'json', maxSupportedTransactionVersion:1 }],signal),
          rpc('getSignatureStatuses', [[signature], { searchTransactionHistory:true }],signal),
        ]);
        if (transaction?.slot !== item.slot || transaction?.blockTime !== item.blockTime
          || statuses?.value?.[0]?.confirmationStatus !== 'finalized' || statuses.value[0].slot !== item.slot)
          throw new Error('Pyth price update finality or identity changed.');
        const verified = decodeFinalizedPythUpdate(transaction, { signature, ...feed, beforeTime, maxAgeSeconds });
        if (!verified || JSON.stringify(verified) !== JSON.stringify(provisional))
          throw new Error('Pyth price update differs from its archived evidence.');
        return verified;
      }
      if (!result.paginationToken) break;
      paginationToken = result.paginationToken;
    }
    throw new Error(`No finalized Pyth ${asset}/USD update within ${maxAgeSeconds} seconds before the trade.`);
  };
}
