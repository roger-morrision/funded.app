import {createRpcStartQueue} from './rpc-start-queue.mjs';
import {guardRpcFinancialResponse} from './rpc-financial-integers.mjs';
import {Connection} from '@solana/web3.js';

// All server instances share Node's HTTP pool. The SDK's per-Connection agents
// otherwise create new connections for each proof/readiness check.
const sharedFetch=(target,options={})=>fetch(target,{...options,
  signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
const directQueue=createRpcStartQueue({maxConcurrent:2,minIntervalMs:500,
  blockIntervalMs:2500,sendIntervalMs:1000,maxQueue:128,maxQueueWaitMs:30000});
async function pacedFetch(transport,target,options={}) {
  let method='unknown';
  try {method=JSON.parse(options.body||'{}').method;} catch { /* SDK validates requests. */ }
  const release=await directQueue.acquire(method);
  if(!release)throw Error('RPC read queue deadline reached.');
  try {options.signal?.throwIfAborted();return await transport(target,options);}
  finally {release();}
}
export class SharedRpcConnection extends Connection {
  constructor(endpoint,options='finalized') {
    const config=typeof options==='string'?{commitment:options}:options;
    const transport=config?.fetch||sharedFetch;
    const guardedTransport=(target,options)=>guardRpcFinancialResponse(transport,target,options);
    const central=process.env.FUNDED_RPC_GATEWAY_ENABLED==='true'&&process.env.FUNDED_RPC_GATEWAY_URL
      &&new URL(endpoint).href===new URL(process.env.FUNDED_RPC_GATEWAY_URL).href;
    // Parallel requests must reach the gateway together to share its atomic
    // account batches. Direct-provider deployments retain the local budget.
    super(endpoint,{disableRetryOnRateLimit:true,...config,fetch:central?guardedTransport:(target,options)=>pacedFetch(guardedTransport,target,options)});
  }
}
