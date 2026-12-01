// One bounded delivery page only. Historical receipts are immutable; account,
// program, vault, payment and signature-status reads must always stay fresh.
// Verifiers still inspect every receipt and current account on each payment.
export function createCommunityReceiptCache(connection){
  const reads=new Map(),methods=new Map();
  return new Proxy(connection,{get(target,name){
    const value=Reflect.get(target,name,target);
    if(typeof value!=='function')return value;
    if(!['getTransaction','getParsedTransaction'].includes(name))return value.bind(target);
    if(!methods.has(name))methods.set(name,(...args)=>{
      const [signature,options]=args;
      if((typeof options==='string'?options:options?.commitment)!=='finalized')return value.apply(target,args);
      let key;try{key=JSON.stringify([name,...args]);}catch{return value.apply(target,args);}
      if(reads.has(key))return reads.get(key);
      const result=Promise.resolve().then(()=>value.apply(target,args)).then(receipt=>{
        if(!Number.isSafeInteger(receipt?.slot)||receipt.slot<=0||receipt.meta?.err!==null
          ||typeof signature!=='string'||receipt.transaction?.signatures?.[0]!==signature)reads.delete(key);
        return receipt;
      },error=>{reads.delete(key);throw error;});
      reads.set(key,result);return result;
    });
    return methods.get(name);
  }});
}
