import {PublicKey} from '@solana/web3.js';
import {createHash} from 'node:crypto';
import {SharedRpcConnection} from '../rpc-connection.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {publishLiveTrade} from './invalidation.mjs';

// SDK reconnect restores subscriptions; HTTP reconciliation repairs silent gaps.
// Display state never replaces financial verification.
export async function startLiveAccountFeed({rpcUrl,wsUrl,wsRpcUrl,accounts=[],cluster,getAccounts=async()=>[],
  maxSubscriptions=512,reconcileIntervalMs=30_000,now=Date.now,onAccount=()=>{},onRemove=()=>{},
  connectionFactory=(url,options)=>new SharedRpcConnection(url,options),notify=publishLiveTrade}={}){
  if((wsUrl&&!['ws:','wss:'].includes(new URL(wsUrl).protocol))||!SOLANA_GENESIS[cluster])throw Error('Invalid account feed configuration.');
  if(!Number.isInteger(maxSubscriptions)||maxSubscriptions<1||maxSubscriptions>2048
    ||!Number.isInteger(reconcileIntervalMs)||reconcileIntervalMs<1000)throw Error('Invalid account feed limits.');
  if(!Array.isArray(accounts)||accounts.length>maxSubscriptions)throw Error('Too many explicit account subscriptions.');
  const connection=connectionFactory(rpcUrl,{commitment:'finalized',wsEndpoint:wsUrl});
  if(await connection.getGenesisHash()!==SOLANA_GENESIS[cluster])throw Error('Account feed RPC network mismatch.');
  if(wsUrl){
    const peerRpcUrl=wsRpcUrl||wsUrl.replace(/^ws/,'http');
    if(peerRpcUrl!==rpcUrl&&await connectionFactory(peerRpcUrl,{commitment:'finalized'}).getGenesisHash()!==SOLANA_GENESIS[cluster])throw Error('Account feed WebSocket peer network mismatch.');
  }
  const subscriptions=new Map();
  let stopped=false,notifications=0,lastNotificationAt=null,reconciling=null,reconcileAgain=false,reconcileFailures=0,lastReconciledAt=null,sourceSlot=null,droppedAccounts=0;
  function accept(address,account,context,source){
    const row=subscriptions.get(address),slot=context?.slot;
    if(stopped||!row||!Number.isSafeInteger(slot)||slot<0||slot<(row.slot??0))return;
    row.slot=slot;sourceSlot=Math.max(sourceSlot??0,slot);
    const freshness={cluster,sourceSlot:slot,commitment:'finalized',observedAt:now(),indexedAt:now(),source};
    onAccount(address,account,freshness,[...row.mints]);
    const fingerprint=account?createHash('sha256').update(`${account.owner}:${account.lamports}:${account.executable}:`).update(Buffer.from(account.data||[])).digest('base64'):'closed';
    const changed=row.fingerprint!==fingerprint;row.fingerprint=fingerprint;
    if(source==='websocket'){notifications++;lastNotificationAt=now();}
    if(changed)for(const mint of row.mints)notify(mint,freshness);
  }
  async function syncSubscriptions(){
    const desired=new Map();
    for(const raw of [...accounts,...await getAccounts()]){
      const address=new PublicKey(raw.address).toBase58(),mint=new PublicKey(raw.mint).toBase58();
      if(!desired.has(address))desired.set(address,new Set());desired.get(address).add(mint);
    }
    droppedAccounts=Math.max(0,desired.size-maxSubscriptions);
    const bounded=new Map([...desired].slice(0,maxSubscriptions));
    for(const [address,row] of subscriptions)if(!bounded.has(address)){
      if(row.id!==null)await connection.removeAccountChangeListener(row.id);subscriptions.delete(address);onRemove(address);
    }
    for(const [address,mints] of bounded){
      if(stopped)break;
      const existing=subscriptions.get(address);
      if(existing){existing.mints=mints;continue;}
      const row={mints,slot:null,fingerprint:null,id:null};subscriptions.set(address,row);
      try{if(wsUrl)row.id=connection.onAccountChange(new PublicKey(address),(account,context)=>accept(address,account,context,'websocket'),'finalized');}
      catch(error){subscriptions.delete(address);throw error;}
    }
  }
  async function reconcile(){
    if(stopped)return;if(reconciling){reconcileAgain=true;return reconciling;}
    reconciling=(async()=>{
      do{
      reconcileAgain=false;
      try{
        await syncSubscriptions();
        if(stopped||typeof connection.getMultipleAccountsInfoAndContext!=='function')return;
        const rows=[...subscriptions.keys()];
        for(let start=0;start<rows.length&&!stopped;start+=100){
          const addresses=rows.slice(start,start+100);
          const minContextSlot=Math.max(0,...addresses.map(address=>subscriptions.get(address)?.slot||0));
          const result=await connection.getMultipleAccountsInfoAndContext(addresses.map(address=>new PublicKey(address)),{commitment:'finalized',minContextSlot});
          if(!Number.isSafeInteger(result?.context?.slot)||result.context.slot<minContextSlot||result.value?.length!==addresses.length)throw Error('Incomplete or regressing account repair.');
          addresses.forEach((address,index)=>accept(address,result.value[index],result.context,'http-reconciliation'));
        }
        lastReconciledAt=now();
      }catch{reconcileFailures++;}
      }while(reconcileAgain&&!stopped);
    })().finally(()=>{reconciling=null;});
    return reconciling;
  }
  try{await syncSubscriptions();}
  catch(error){await Promise.allSettled([...subscriptions.values()].filter(row=>row.id!==null).map(row=>connection.removeAccountChangeListener(row.id)));throw error;}
  const timer=setInterval(()=>{void reconcile();},reconcileIntervalMs);timer.unref?.();
  return {reconcile,
    stats:()=>({cluster,mode:wsUrl?'websocket':'http-reconciliation',subscriptions:subscriptions.size,notifications,lastNotificationAt,lastReconciledAt,reconcileFailures,sourceSlot,droppedAccounts,reconciling:Boolean(reconciling)}),
    async stop(){stopped=true;clearInterval(timer);await reconciling;await Promise.allSettled([...subscriptions.values()].filter(row=>row.id!==null).map(row=>connection.removeAccountChangeListener(row.id)));for(const address of subscriptions.keys())onRemove(address);subscriptions.clear();}};
}
