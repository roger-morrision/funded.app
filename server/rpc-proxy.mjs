import {rpcWriteBlocked} from './network-write-policy.mjs';
import {rpcSubmissionBlocked} from './rpc-submission-policy.mjs';
import {hasSelectedDevnetGeneration} from './custody-legacy-signer-boundary.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
import {RPC_WRITE_OUTCOME_HEADER,RPC_WRITE_UNSENT,RPC_WRITE_COMPLETED,matchedRpcWriteOutcome,rpcHttpRateRefused,writableRpcMethod} from './rpc-write-outcome.mjs';

function gatewayRefusalEnvelope(request,status,response){
  return [400,403,429,503].includes(status)&&response?.jsonrpc==='2.0'&&response.id===(request.id??null)
    &&!Object.hasOwn(response,'result')&&!Object.hasOwn(response,'method')
    &&Number.isInteger(response.error?.code)&&typeof response.error?.message==='string';
}

// Created once by the server composition layer; state belongs to this instance.
export function createSolanaRpcProxy({
  store,
  solanaRpcUrl,
  body,
  authorized,
  clientKey,
  json,
  rpcMethods,
  solanaCluster = 'devnet',
  env = process.env,
  centralized = process.env.FUNDED_RPC_GATEWAY_ENABLED === 'true',
  fetch = (...args) => globalThis.fetch(...args),
  lifecycle = processLifecycle,
}) {
  const rpcCache = new Map();
  let rpcInflight = 0;

  async function proxySolanaRpc(req, res) {
    const origin = String(req.headers.origin || '');
    if (origin) {
      let allowed = false;
      try { allowed = ['localhost', '127.0.0.1'].includes(new URL(origin).hostname) || origin === process.env.CORS_ORIGIN; } catch {}
      if (!allowed) return json(res, 403, { error: 'RPC origin is not allowed.' });
    }
    const request = await body(req);
    if (!request || request.jsonrpc !== '2.0' || !rpcMethods.has(request.method) || !Array.isArray(request.params)) return json(res, 400, { jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: 'Unsupported Solana RPC request.' } });
    if(hasSelectedDevnetGeneration(env)&&['sendTransaction','simulateTransaction','requestAirdrop'].includes(request.method))return json(res,403,{jsonrpc:'2.0',id:request.id??null,error:{code:-32000,message:'Selected Devnet generation requires its owned custody transaction path.'}});
    if (rpcWriteBlocked(solanaCluster,request.method,env)) return json(res,403,{jsonrpc:'2.0',id:request.id??null,error:{code:-32000,message:'Mainnet transaction submission is not enabled.'}});
    const writable = writableRpcMethod(request.method);
    if (request.method === 'getProgramAccounts' && !authorized(req)) return json(res, 401, { error: 'Privileged Solana RPC authorization is required.' });
    const now = Date.now();
    if (['sendTransaction', 'simulateTransaction'].includes(request.method) && (typeof request.params[0] !== 'string' || request.params[0].length > 3_000)) return json(res, 400, { error: 'Invalid serialized transaction.' });
    if (request.method === 'getSignaturesForAddress') {
      const options = request.params.length === 1 ? {} : request.params[1];
      if (request.params.length < 1 || request.params.length > 2 || !options || typeof options !== 'object' || Array.isArray(options)) {
        return json(res, 400, { error: 'Signature lookup requires an address and an optional configuration object.' });
      }
      const { limit: requestedLimit, ...config } = options;
      const limit = Object.hasOwn(options, 'limit') ? requestedLimit : 100;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return json(res, 400, { error: 'Signature lookup limit must be an integer from 1 to 100.' });
      // Solana defaults to 1,000 if omitted. Normalize before cache keys and
      // forwarding so omitted and explicit capped limits use the same request.
      request.params = [request.params[0], { ...config, limit }];
    }
    // Only immutable finalized proofs may be cached. Balances, accounts,
    // blockhashes and preflight reads must reflect the latest upstream state.
    const cacheable = !centralized && ['getTransaction', 'getBlock'].includes(request.method)
      && request.params?.[1]?.commitment === 'finalized';
    const cacheKey = cacheable ? JSON.stringify([request.method, request.params]) : null;
    const cached = cacheKey && rpcCache.get(cacheKey);
    const client = clientKey(req);
    const windowStart = Math.floor(now / 60_000) * 60_000;
    const cost = cached?.expiresAt > now ? 1 : ({ getProgramAccounts: 20, sendTransaction: 10, simulateTransaction: 8, getTransaction: 3, getSignaturesForAddress: 3, requestAirdrop: 20 }[request.method] || 1);
    // Keep a small, bounded read budget for an explicit user quote preview so
    // background discovery cannot starve its on-chain account checks.
    const previewRead = new URL(req.url, 'http://localhost').searchParams.get('purpose') === 'trade-preview'
      && ['getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getTokenAccountsByOwner', 'getTokenAccountBalance', 'getMinimumBalanceForRentExemption'].includes(request.method);
    const portfolioRead = new URL(req.url, 'http://localhost').searchParams.get('purpose') === 'portfolio'
      && ['getTokenAccountsByOwner','getBalance'].includes(request.method);
    const rateKey = previewRead ? `rpc-preview:${client}` : portfolioRead ? `rpc-portfolio:${client}` : `rpc:${client}`;
    const rateLimit = previewRead || portfolioRead ? 40 : 120;
    if (!await store.chargeRpcRate(rateKey, cost, rateLimit, windowStart)
      || (writable && !await store.chargeRpcRate(`rpc-write:${client}`, 1, 10, windowStart))) return json(res, 429, { jsonrpc: '2.0', id: request.id, error: { code: 429, message: 'Solana RPC limit reached; retry shortly.' } });
    if (cached?.expiresAt > now) return json(res, 200, { ...cached.data, id: request.id });
    // Reserve three of the existing twelve slots for explicit previews/writes.
    const interactive=previewRead||['sendTransaction','simulateTransaction'].includes(request.method);
    if (rpcInflight >= (interactive?12:portfolioRead?11:9)) return json(res, 429, { jsonrpc: '2.0', id: request.id, error: { code: 429, message: 'Solana RPC is busy; retry shortly.' } });
    rpcInflight += 1;
    const controller = new AbortController();
    let timeout, forwarding;
    const deadline = new Promise((_resolve, reject) => {
      timeout = setTimeout(() => {controller.abort();reject(new Error('RPC deadline reached.'));},15_000);
    });
    // Submission-policy lookups share the deadline, but may outlive it.
    void deadline.catch(()=>{});
    try {
      const readAccounts = async addresses => {
        const id = 'funded-submission-lookups';
        const response = await fetch(solanaRpcUrl, {method:'POST', headers:{'content-type':'application/json'},
          body:JSON.stringify({jsonrpc:'2.0',id,method:'getMultipleAccounts',params:[addresses,{encoding:'base64',commitment:'finalized'}]}), signal:controller.signal});
        const proof = await response.json();
        if (!response.ok || proof?.jsonrpc !== '2.0' || proof.id !== id || proof.error) throw Error('Lookup unavailable');
        return proof.result;
      };
      if (await rpcSubmissionBlocked(solanaCluster, request, {env,readAccounts})) return json(res,403,
        {jsonrpc:'2.0',id:request.id??null,error:{code:-32000,message:'Transaction is not permitted by the Mainnet non-program policy.'}});
      const payload = JSON.stringify(request);
      const forward = async () => {
        const upstream = await fetch(solanaRpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal: controller.signal });
        let bodyLost=false;
        const result = await upstream.json().catch(error => {
          bodyLost=!(error instanceof SyntaxError);
          return null;
        });
        return {upstream,result,bodyLost};
      };
      controller.signal.throwIfAborted();
      // Rate admission and native submission lookups may outlive the original
      // selection check. Recheck before registering or forwarding any wire.
      if(hasSelectedDevnetGeneration(env)&&['sendTransaction','simulateTransaction','requestAirdrop'].includes(request.method))return json(res,403,{jsonrpc:'2.0',id:request.id??null,error:{code:-32000,message:'Selected Devnet generation requires its owned custody transaction path.'}});
      if(writable){
        forwarding=lifecycle.runOperation('rpc-http-write-forward',async()=>{
          let confirmed=false;
          try{
            const {upstream,result,bodyLost}=await forward();
            const matched=matchedRpcWriteOutcome(request.id,result);
            const status=upstream.status;
            const gatewayRefusal=centralized&&gatewayRefusalEnvelope(request,status,result);
            if(centralized){
              // Legacy and unknown gateway versions may already have normalized
              // contradictory provider replies into a valid-looking response.
              const evidence=upstream.headers?.get(RPC_WRITE_OUTCOME_HEADER);
              confirmed=(gatewayRefusal&&evidence===RPC_WRITE_UNSENT)
                ||(matched&&status===200&&evidence===RPC_WRITE_COMPLETED);
            }else{
              confirmed=(!bodyLost&&rpcHttpRateRefused(status,result))||(matched&&status!==429&&status<500);
            }
            return {upstream,result,valid:matched||gatewayRefusal};
          }finally{
            if(!confirmed)lifecycle.recordFailure({group:'http',name:'rpc-http-write-forward'});
          }
        });
        const release=()=>{rpcInflight-=1;};
        void forwarding.then(release,release);
      }
      const {upstream,result,valid=true}=await (forwarding ? Promise.race([forwarding,deadline]) : forward());
      if (upstream.status === 429) return json(res, 429, { jsonrpc: '2.0', id: request.id, error: { code: 429, message: 'Solana RPC is rate limited; retry shortly.' } });
      if (!valid || !result || typeof result !== 'object') return json(res, 502, { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Solana RPC returned an invalid response.' } });
      if (cacheKey && upstream.ok && !result.error && result.result != null) {
        if (rpcCache.size > 500) rpcCache.clear();
        rpcCache.set(cacheKey, { data: result, expiresAt: Date.now() + (request.method === 'getTransaction' ? 30_000 : request.method === 'getLatestBlockhash' ? 1_000 : 5_000) });
      }
      // Record why a wallet-signed send or simulation was rejected (no transaction bytes logged).
      if (['sendTransaction', 'simulateTransaction'].includes(request.method) && (result.error || result.result?.value?.err))
        console.warn(JSON.stringify({ event: 'rpc_send_rejected', method: request.method, status: upstream.status,
          error: result.error ? { code: result.error.code, message: String(result.error.message || '').slice(0, 300), logs: (result.error.data?.logs || []).slice(-6) }
            : { err: result.result.value.err, logs: (result.result.value.logs || []).slice(-6) } }));
      return json(res, upstream.status, result);
    } catch { return json(res, 502, { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Solana RPC is unavailable.' } }); }
    finally { clearTimeout(timeout); if(!forwarding)rpcInflight -= 1; }
  }

  return { proxySolanaRpc };
}
