// Internal read-only audit consumers share immutable transaction bodies within
// one scan. Account balances, history heads and network checks always stay fresh.
export function withFinalizedTransactionCache(connection,{maxEntries=2000}={}){
 if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw Error('Invalid finalized transaction cache capacity.');
 const entries=new Map();
 return new Proxy(connection,{get(target,key){
  const value=target[key];if(typeof value!=='function')return value;
  if(key!=='getTransaction')return value.bind(target);
  return (signature,options)=>{
   if(options?.commitment!=='finalized')return value.call(target,signature,options);
   const id=JSON.stringify([signature,options]);if(entries.has(id))return entries.get(id);
   if(entries.size>=maxEntries)entries.delete(entries.keys().next().value);
   const pending=Promise.resolve().then(()=>value.call(target,signature,options)).then(tx=>{
    if(!tx?.meta||!Number.isSafeInteger(tx.slot)||tx.slot<1||!tx.transaction?.signatures?.includes(signature)){
     if(entries.get(id)===pending)entries.delete(id);
    }
    return tx;
   },error=>{if(entries.get(id)===pending)entries.delete(id);throw error;});
   entries.set(id,pending);return pending;
  };
 }});
}
