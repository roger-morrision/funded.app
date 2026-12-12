import {requireSolanaCluster,SOLANA_GENESIS} from '../../solana-network.js';

// A display-only cache. Batch hits require one coherent RPC context slot;
// independently streamed vault balances must not masquerade as an atomic quote.
export function createDisplayAccountStore({cluster,now=Date.now,maxAgeMs=30_000,maxEntries=2048,maxBytes=16*1024*1024}={}){
  requireSolanaCluster(cluster);
  const entries=new Map(),markets=new Map(),marketListeners=new Set();let bytes=0,hits=0,misses=0,rejected=0;
  const key=value=>typeof value==='string'?value:value.toBase58();
  const remove=address=>{const id=key(address),row=entries.get(id);if(row)bytes-=row.bytes;entries.delete(id);};
  function write(address,account,freshness){
    const id=key(address),prior=entries.get(id);
    if(freshness?.cluster!==cluster||freshness.commitment!=='finalized'||!Number.isSafeInteger(freshness.sourceSlot)
      ||freshness.sourceSlot<0||freshness.sourceSlot<(prior?.freshness.sourceSlot??0)){rejected++;return false;}
    const size=account?.data?.length||0;
    if(size>maxBytes)return false;
    remove(id);
    while(entries.size&&(entries.size>=maxEntries||bytes+size>maxBytes))remove(entries.keys().next().value);
    entries.set(id,{account:account?{...account,data:Buffer.from(account.data)}:null,bytes:size,freshness:{...freshness},at:now()});bytes+=size;
    return true;
  }
  function batch(addresses,{minContextSlot=0}={}){
    const rows=addresses.map(address=>entries.get(key(address))),slot=rows[0]?.freshness.sourceSlot;
    if(!rows.length||rows.some(row=>!row||now()-row.at>maxAgeMs||row.freshness.sourceSlot!==slot)||slot<minContextSlot){misses++;return null;}
    hits++;
    return {context:{slot},value:rows.map(row=>row.account?{...row.account,data:Buffer.from(row.account.data)}:null),
      freshness:{cluster,sourceSlot:slot,commitment:'finalized',observedAt:Math.min(...rows.map(row=>row.freshness.observedAt)),indexedAt:Math.min(...rows.map(row=>row.freshness.indexedAt))}};
  }
  function rememberMarket(mint,snapshot){
    const id=key(mint),pool=snapshot.pool,curve=snapshot.curve;
    let quoteMint=pool?.quoteMint||curve?.quoteMint;if(!quoteMint)return;
    if(quoteMint==='11111111111111111111111111111111')quoteMint='So11111111111111111111111111111111111111112';
    const sourceSlot=Math.max(snapshot.slot||0,pool?.slot||0,curve?.slot||0),prior=markets.get(id);
    if(prior&&sourceSlot<prior.sourceSlot)return;
    const value={quoteMint,pool:pool?.pool||null,poolBaseTokenAccount:pool?.poolBaseTokenAccount||null,poolQuoteTokenAccount:pool?.poolQuoteTokenAccount||null};
    const changed=!prior||JSON.stringify(prior.value)!==JSON.stringify(value);
    if(!markets.has(id)&&markets.size>=256)markets.delete(markets.keys().next().value);
    markets.set(id,{value,sourceSlot});
    if(changed)for(const listener of marketListeners){try{listener(id);}catch{}}
  }
  return {cluster,write,batch,remove,rememberMarket,markets:()=>new Map([...markets].map(([mint,row])=>[mint,row.value])),
    onMarket:listener=>{marketListeners.add(listener);return()=>marketListeners.delete(listener);},
    requiredSlot:addresses=>Math.max(0,...addresses.map(address=>entries.get(key(address))?.freshness.sourceSlot||0)),
    stats:()=>({cluster,genesis:SOLANA_GENESIS[cluster],entries:entries.size,bytes,hits,misses,rejected})};
}

const stores=new Map();
export function displayAccountsForCluster(cluster){
  requireSolanaCluster(cluster);
  if(!stores.has(cluster))stores.set(cluster,createDisplayAccountStore({cluster}));
  return stores.get(cluster);
}

// Apply explicitly to display readers only, never to transaction construction,
// payment verification, eligibility or settlement connections.
export function withDisplayAccounts(connection,store){
  let lastFreshness=null;
  const observe=freshness=>{lastFreshness=lastFreshness?{...freshness,sourceSlot:Math.min(lastFreshness.sourceSlot,freshness.sourceSlot),
    observedAt:Math.min(lastFreshness.observedAt,freshness.observedAt),indexedAt:Math.max(lastFreshness.indexedAt,freshness.indexedAt)}:freshness;};
  return new Proxy(connection,{get(target,property){
    if(property==='displayFreshness')return lastFreshness;
    if(property==='getMultipleAccountsInfoAndContext')return async(addresses,config)=>{
      const options=typeof config==='object'&&config?config:{};
      const cached=store.batch(addresses,options);if(cached){observe(cached.freshness);return cached;}
      const minContextSlot=Math.max(options.minContextSlot||0,store.requiredSlot(addresses));
      const result=await target.getMultipleAccountsInfoAndContext(addresses,{...options,commitment:'finalized',minContextSlot});
      const at=Date.now();
      if(!Number.isSafeInteger(result?.context?.slot)||result.context.slot<Math.max(minContextSlot,store.requiredSlot(addresses))||result.value?.length!==addresses.length)throw Error('Incomplete or regressing display account batch.');
      const freshness={cluster:store.cluster,sourceSlot:result.context.slot,commitment:'finalized',observedAt:at,indexedAt:at};
      observe(freshness);
      addresses.forEach((address,index)=>store.write(address,result.value[index],freshness));
      return {...result,freshness};
    };
    const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;
  }});
}
