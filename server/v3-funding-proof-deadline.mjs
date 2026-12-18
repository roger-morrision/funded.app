import {trackProcessOperation} from './process-lifecycle.mjs';

// This scope is only for pre-submission evidence. Never use it to race a
// broadcast: an expired proof deadline says nothing about transaction outcomes.
export async function withFundingProofDeadline({connectionFactory,url,store,timeoutMs=85_000,transport=fetch},read) {
  const controller=new AbortController(), {signal}=controller;
  const timeout=Object.assign(new Error('Finalized V3 funding proof verification timed out. Retry shortly.'),{code:'V3_PROOF_TIMEOUT'});
  let rejectDeadline;
  const deadline=new Promise((_,reject)=>{rejectDeadline=reject;});
  const timer=setTimeout(()=>{controller.abort(timeout);rejectDeadline(timeout);},timeoutMs);
  const pending=new Set();
  const bounded=work=>{
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason);
      pending.add(abort);
      trackProcessOperation('funding-proof-read',()=>Promise.resolve().then(()=>{
        signal.throwIfAborted();
        return work();
      })).then(resolve,reject)
        .finally(()=>pending.delete(abort));
    });
  };
  signal.addEventListener('abort',()=>{for(const reject of pending)reject();},{once:true});
  try {
    const raw=connectionFactory(url,{commitment:'finalized',fetch:(target,options={})=>{
      signal.throwIfAborted();
      return transport(target,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(30_000),...(options.signal?[options.signal]:[])])});
    }});
    const connection=new Proxy(raw,{get(target,name){
      const value=Reflect.get(target,name,target);
      if(typeof value!=='function')return value;
      // Simulation sends nothing: app-first claims simulate before they co-sign.
      if(!String(name).startsWith('get')&&name!=='isBlockhashValid'&&name!=='simulateTransaction')return ()=>{throw new Error('Funding proof connection is read-only.');};
      return (...args)=>bounded(()=>value.apply(target,args));
    }});
    let snapshot;
    const changes=[];
    const loadSnapshot=async()=>{
      if(snapshot===undefined)snapshot=structuredClone(await bounded(()=>store.read()));
      signal.throwIfAborted();
      return snapshot;
    };
    // Reconciliation may prepare local revisions, but this proof scope never
    // enters persistence. In-flight saves cannot be canceled safely.
    const proofStore={
      read:()=>bounded(async()=>structuredClone(await loadSnapshot())),
      update:change=>bounded(async()=>{
        const draft=structuredClone(await loadSnapshot());
        signal.throwIfAborted();
        const result=change(draft);
        snapshot=draft;
        changes.push(change);
        return result;
      }),
    };
    const value=await Promise.race([trackProcessOperation('funding-proof',()=>Promise.resolve().then(
      ()=>read({connection,store:proofStore,signal}))),deadline]);
    let committed=false;
    return {value,commit:async()=>{
      if(committed)throw new Error('Funding reconciliation was already committed.');
      committed=true;
      // The caller invokes this only after successful proofs, outside the
      // disposed deadline. Original reconciliation concurrency checks run
      // again against the actual current state before saving anything.
      for(const change of changes)await store.update(change);
    }};
  } finally {
    clearTimeout(timer);
    controller.abort(timeout);
  }
}
