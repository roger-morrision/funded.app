import { isRpcQuotaRejection } from './rpc-failover.mjs';
import {requireSolanaCluster,SOLANA_GENESIS} from '../solana-network.js';
import {createRpcStartQueue} from './rpc-start-queue.mjs';
import {RPC_WRITE_OUTCOME,RPC_WRITE_UNCONFIRMED,RPC_WRITE_UNSENT,providerRpcWriteOutcome,writableRpcMethod} from './rpc-write-outcome.mjs';

// Round-robin over free RPC endpoints; a rate-limited or failing endpoint cools
// down while the others serve. Paid endpoints (e.g. Helius) are used only when
// every free endpoint is cooling down. Writes are never replayed after an
// ambiguous outcome; only explicit quota/rate rejections move to the next one.
// Methods free public RPCs refuse or throttle hard (indexed account scans,
// holder lists, history) and transaction sends go to the paid endpoint first;
// cheap point reads stay on free endpoints first to save paid credits. A blockhash is read from the
// same provider that later simulates and sends the transaction, because different providers
// differ by a few slots and answer "Blockhash not found" for a hash their peer just issued.
export const PAID_FIRST_METHODS = new Set(['getTokenAccountsByOwner', 'getTokenLargestAccounts', 'getProgramAccounts',
  'getSignaturesForAddress', 'getTransaction', 'getTokenAccountsByDelegate', 'sendTransaction', 'simulateTransaction',
  'getPriorityFeeEstimate', 'getLatestBlockhash', 'isBlockhashValid', 'getAsset', 'getAssetsByOwner', 'searchAssets', 'getTokenAccounts']);
const COMMITTED_CONTEXT_METHODS=new Set(['getBalance','getAccountInfo','getMultipleAccounts','getProgramAccounts',
  'getTokenAccountsByOwner','getTokenAccountsByDelegate','getTokenSupply','getTokenAccountBalance','getTokenLargestAccounts','getLatestBlockhash','getStakeMinimumDelegation']);
export function createRotatingRpcTransport({ free = [], paid = [], now = Date.now, cooldownMs = 30_000, quotaCooldownMs = 3_600_000, paidFirst = PAID_FIRST_METHODS,cluster,maxSlotLag=32,minIntervalMs=0,maxConcurrent=4 } = {}) {
  if(cluster)requireSolanaCluster(cluster);
  if(!Number.isSafeInteger(maxSlotLag)||maxSlotLag<0)throw Error('Invalid provider slot lag limit.');
  const heads=new Map();
  const queue=createRpcStartQueue({minIntervalMs,maxConcurrent,blockIntervalMs:0,sendIntervalMs:0,maxQueue:128,maxQueueWaitMs:30000});
  const call=async(entry,payload)=>{
    const release=await queue.acquire(payload.method);
    if(!release)throw Error('RPC pool queue deadline reached.');
    try{return await entry.transport(payload);}finally{release();}
  };
  const pool = [...free.map(t => ({ ...t, tier: 'free' })), ...paid.map(t => ({ ...t, tier: 'paid' }))]
    .map(entry => ({ ...entry, coolUntil: 0, requests: 0, failures: 0,verified:false,checking:null,staleResponses:0,latestSlot:null }));
  if (!pool.length) throw Error('At least one RPC endpoint is required.');
  let cursor = 0, paidCursor = 0;
  // Endpoints that refuse a specific method (e.g. PublicNode's "indexed requests
  // require a personal token" 403) skip only that method for an hour.
  const methodBlocked = new Map();
  const blocked = (entry, method) => (methodBlocked.get(`${entry.name}:${method}`) || 0) > now();
  function candidates(method) {
    const t = now(), order = [];
    const freeReady = pool.filter(entry => entry.tier === 'free' && entry.coolUntil <= t && !blocked(entry, method));
    for (let i = 0; i < freeReady.length; i++) order.push(freeReady[(cursor + i) % freeReady.length]);
    cursor = (cursor + 1) % Math.max(1, freeReady.length);
    const paidAll = pool.filter(entry => entry.tier === 'paid' && entry.coolUntil <= t && !blocked(entry, method));
    const paidReady = paidAll.map((_, i) => paidAll[(paidCursor + i) % paidAll.length]);
    if (paidAll.length) paidCursor = (paidCursor + 1) % paidAll.length;
    if (paidFirst.has(method)) order.unshift(...paidReady); else order.push(...paidReady);
    if (!order.length) order.push([...pool].sort((a, b) => a.coolUntil - b.coolUntil)[0]);
    return order;
  }
  const transport = async payload => {
    const readonly = /^get[A-Z][A-Za-z0-9]*$/.test(payload.method) || payload.method === 'isBlockhashValid';
    let earlierWriteUnconfirmed=false;
    const withEarlierEvidence=response=>earlierWriteUnconfirmed ? {...response,[RPC_WRITE_OUTCOME]:RPC_WRITE_UNCONFIRMED} : response;
    let last = { status: 503, headers: {}, body: null };
    for (const entry of candidates(payload.method)) {
      if(cluster&&!entry.verified&&payload.method!=='getGenesisHash'){
        entry.checking||=(async()=>{
          entry.requests++;
          const id='funded-pool-identity';
          try{
            const response=await call(entry,{jsonrpc:'2.0',id,method:'getGenesisHash',params:[]});
            entry.verified=response.status===200&&response.body?.id===id&&response.body?.result===SOLANA_GENESIS[cluster];
          }catch{entry.verified=false;}
          if(!entry.verified){entry.failures++;entry.coolUntil=now()+cooldownMs;}
        })().finally(()=>{entry.checking=null;});
        await entry.checking;if(!entry.verified)continue;
      }
      entry.requests++;
      let response;
      try { response = await call(entry,payload); }
      catch (error) {
        entry.failures++; entry.coolUntil = now() + cooldownMs;
        if (!readonly) throw error;
        continue;
      }
      if(cluster&&payload.method==='getGenesisHash'){
        if(response.status===200&&response.body?.id===payload.id&&response.body?.result===SOLANA_GENESIS[cluster])entry.verified=true;
        else{entry.failures++;entry.coolUntil=now()+cooldownMs;continue;}
      }
      // A newer WebSocket observation can lead an HTTP peer. Keep the caller's
      // minimum slot and try another paced reader rather than ending repair.
      if(readonly&&response.status===200&&response.body?.id===payload.id&&response.body?.error?.code===-32016){
        entry.staleResponses++;entry.failures++;entry.coolUntil=now()+cooldownMs;
        last=response;continue;
      }
      const slot=response.body?.result?.context?.slot;
      if(COMMITTED_CONTEXT_METHODS.has(payload.method)&&Number.isSafeInteger(slot)){
        const options=payload.params?.[['getLatestBlockhash','getStakeMinimumDelegation'].includes(payload.method)?0:1]||{};
        const commitment=typeof options==='string'?options:options.commitment||'finalized';
        const required=Math.max(options.minContextSlot||0,(heads.get(commitment)||0)-maxSlotLag);
        entry.latestSlot=slot;
        if(slot<required){
          entry.staleResponses++;entry.failures++;entry.coolUntil=now()+cooldownMs;
          last={status:503,headers:{},body:{jsonrpc:'2.0',id:payload.id,error:{code:-32016,message:'RPC provider is behind the required slot.'}}};continue;
        }
        heads.set(commitment,Math.max(heads.get(commitment)||0,slot));
      }
      const quota = isRpcQuotaRejection(response);
      const outage = readonly && [500, 502, 503, 504].includes(response.status) && !(response.body && typeof response.body === 'object' && Object.hasOwn(response.body, 'result'));
      const unsupported = readonly && response.body?.error && [-32601, 35, -32052].includes(response.body.error.code);
      const refused = readonly && !quota && (response.status === 403 || /personal token|not (?:supported|available)|disabled/i.test(String(response.body?.error?.message || '')));
      if (refused) { methodBlocked.set(`${entry.name}:${payload.method}`, now() + 3_600_000); last = response; continue; }
      if (!quota && !outage && !unsupported) return withEarlierEvidence(response);
      entry.failures++;
      entry.coolUntil = now() + (quota && /usage|credit|quota/i.test(JSON.stringify(response.body || '')) ? quotaCooldownMs : cooldownMs);
      last = response;
      // An explicit 401/403 means the endpoint never accepted the write; another may.
      if (!readonly && !quota && ![401, 403].includes(response.status)) return withEarlierEvidence(response);
      if(writableRpcMethod(payload.method)&&providerRpcWriteOutcome(payload.id,response)!==RPC_WRITE_UNSENT)earlierWriteUnconfirmed=true;
    }
    return withEarlierEvidence(last);
  };
  transport.stats = () => ({ rotating: true, endpoints: pool.map(entry => ({ name: entry.name, tier: entry.tier, requests: entry.requests,
    failures: entry.failures,verified:entry.verified,latestSlot:entry.latestSlot,staleResponses:entry.staleResponses, coolingForMs: Math.max(0, entry.coolUntil - now()) })) });
  transport.close = () => pool.forEach(entry => entry.transport.close?.());
  return transport;
}
