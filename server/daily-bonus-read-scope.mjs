import {trackProcessOperation} from './process-lifecycle.mjs';

// Guard existing read connections. Providers may keep an already-started call
// alive, but cancellation rejects its result and prevents every follow-on call.
// This scope cannot sign, simulate or send transactions.
export function abortableBonusReads(connection,signal){
  if(!signal)return connection;
  return new Proxy(connection,{get(target,name){
    const value=Reflect.get(target,name,target);
    if(typeof value!=='function')return value;
    if(!String(name).startsWith('get')&&name!=='isBlockhashValid')return()=>{throw new Error('Bonus evidence connection is read-only.');};
    return async(...args)=>{
      signal.throwIfAborted();
      let rejectAbort;
      const aborted=new Promise((_,reject)=>{rejectAbort=()=>reject(signal.reason);signal.addEventListener('abort',rejectAbort,{once:true});});
      try{
        const raw=trackProcessOperation('daily-bonus-rpc-read',()=>Promise.resolve().then(()=>{
          signal.throwIfAborted();
          return value.apply(target,args);
        }));
        const result=await Promise.race([raw,aborted]);
        signal.throwIfAborted();return result;
      }finally{signal.removeEventListener('abort',rejectAbort);}
    };
  }});
}
