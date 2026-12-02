// Read-only evidence scope. Expiry prevents queued/follow-on RPC calls and
// aborts transports that support AbortSignal. Never wrap a transaction send.
export function createReserveReadScope({makeConnection,url,timeoutMs=20_000,transport=fetch}){
 const controller=new AbortController(),{signal}=controller,pending=new Set(),deadline=Date.now()+timeoutMs;
 const timeout=Object.assign(new Error('Reserve verification budget exhausted.'),{code:'RESERVE_READ_TIMEOUT'});
 const timer=setTimeout(()=>controller.abort(timeout),timeoutMs);
 function check(){
  if(Date.now()>=deadline&&!signal.aborted)controller.abort(timeout);
  signal.throwIfAborted();
 }
 signal.addEventListener('abort',()=>{for(const reject of pending)reject(signal.reason);pending.clear();},{once:true});
 function bounded(read){
  return new Promise((resolve,reject)=>{
   try{check();}catch(error){reject(error);return;}
   pending.add(reject);
   Promise.resolve().then(()=>{check();return read();}).then(resolve,reject).finally(()=>pending.delete(reject));
  });
 }
 function connectionFor(endpoint,externalSignal){
  check();externalSignal?.throwIfAborted();
  const raw=makeConnection(endpoint,{commitment:'finalized',fetch:(target,options={})=>{
   check();externalSignal?.throwIfAborted();
   return transport(target,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(30_000),
    ...(externalSignal?[externalSignal]:[]),...(options.signal?[options.signal]:[])])});
  }});
  return new Proxy(raw,{get(target,name){
   const value=Reflect.get(target,name,target);
   if(typeof value!=='function')return value;
   if(!String(name).startsWith('get')&&name!=='isBlockhashValid')return()=>{throw Error('Reserve evidence connection is read-only.');};
   return(...args)=>bounded(()=>{externalSignal?.throwIfAborted();return value.apply(target,args);});
  }});
 }
 return{connection:connectionFor(url),connectionFor,bounded,signal,dispose:()=>{clearTimeout(timer);controller.abort(timeout);}};
}
