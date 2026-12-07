import {Connection} from '@solana/web3.js';
// One recovery attempt for temporary read failures, inside the same total
// deadline. Verification errors and transaction submissions never retry here.
export function createWalletTradeConnection(url,{fetchImpl=fetch,signal=AbortSignal.timeout(20000),
 wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onFailure=()=>{}}={}){
 const report=value=>{try{onFailure(value);}catch{/* Diagnostics cannot change read results. */}};
 return new Connection(url,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:async(target,init)=>{
  const request=JSON.parse(init.body),method=request.method;
  if(!/^get[A-Z]/.test(method))throw Error('Wallet history connection is read-only.');
  for(let attempt=1;attempt<=2;attempt++){
   signal.throwIfAborted();let response;
   try{response=await fetchImpl(target,{...init,signal});}
   catch(error){
    report({method,attempt,reason:signal.aborted?'deadline':'transport'});
    if(attempt===2||signal.aborted||!['TypeError','TimeoutError'].includes(error.name))throw error;
    await wait(200);continue;
   }
   let rpcError;
   if(response.ok)try{rpcError=(await response.clone().json())?.error;}catch{/* SDK validates malformed bodies. */}
   const transient=[429,502,503,504].includes(response.status)||rpcError?.code===429
    ||rpcError?.code===-32005&&/queue|unavailable|rate limit|cooling|busy/i.test(rpcError.message||'');
   if(!transient)return response;
   report({method,attempt,reason:'rpc-unavailable',http:response.status,code:rpcError?.code});
   if(attempt===2||signal.aborted)return response;
   await response.body?.cancel();await wait(200);
  }
 }});
}
