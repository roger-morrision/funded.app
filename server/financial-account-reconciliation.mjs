import {PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS,requireSolanaCluster} from '../solana-network.js';
const key=x=>typeof x==='string'?x:x?.pubkey?key(x.pubkey):x?.toBase58?.();
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const contexts=new WeakMap();
export async function createFinalizedAccountReconciliationContext({connection,cluster}){
 requireSolanaCluster(cluster);
 if(await connection.getGenesisHash()!==SOLANA_GENESIS[cluster])throw Error('Account reconciliation requires the selected genesis hash.');
 const firstAvailable=await connection.getFirstAvailableBlock();
 if(!integer(firstAvailable))throw Error('Archive coverage unavailable.');
 const context=Object.freeze({cluster,firstAvailableBlock:firstAvailable});
 contexts.set(context,{connection,cluster,firstAvailable});return context;
}
export async function recheckFinalizedAccountReconciliationContext({connection,context,coverageStartSlot}){
 const saved=contexts.get(context);
 if(!saved||saved.connection!==connection)throw Error('Reconciliation context differs from its RPC connection.');
 if(await connection.getGenesisHash()!==SOLANA_GENESIS[saved.cluster])throw Error('Account reconciliation genesis hash changed.');
 const firstAvailable=await connection.getFirstAvailableBlock();
 if(!integer(firstAvailable)||firstAvailable>coverageStartSlot)throw Error('Archive coverage advanced past the launch window.');
}

// A current balance is insufficient: require an independently verified launch
// floor, an unbroken finalized history, an exact opening and a closing bank.
// This proves this SOL account only; it does not combine token assets or infer
// economic entitlements from account movements.
export async function reconcileFinalizedAccountHistory({connection,address,cluster,coverageStartSlot,maxPages=10,pageSize=100,context}){
 const unavailable=reason=>({status:'unavailable',address,asset:'SOL',reason});
 try{
  requireSolanaCluster(cluster);const account=new PublicKey(address);
  if(!integer(coverageStartSlot)||coverageStartSlot<1)return unavailable('independent-launch-floor-required');
  const shared=context?contexts.get(context):contexts.get(await createFinalizedAccountReconciliationContext({connection,cluster}));
  if(!shared||shared.connection!==connection||shared.cluster!==cluster)return unavailable('rpc-network-or-context-mismatch');
  if(!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>100||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>1000)return unavailable('invalid-history-bounds');
  const firstAvailable=shared.firstAvailable;
  if(!integer(firstAvailable)||firstAvailable>coverageStartSlot)return unavailable('archive-coverage-unavailable');
  const references=[],seen=new Set();let before,complete=false,previous=Number.MAX_SAFE_INTEGER;
  for(let page=0;page<maxPages;page++){
   const rows=await connection.getSignaturesForAddress(account,{limit:pageSize,...(before?{before}:{})},'finalized');
   if(!Array.isArray(rows)||rows.length>pageSize)return unavailable('history-page-invalid');
   for(const row of rows){
    if(!row?.signature||seen.has(row.signature)||row.confirmationStatus!=='finalized'||!integer(row.slot)||row.slot>previous)return unavailable('history-order-or-finality-gap');
    seen.add(row.signature);previous=row.slot;references.push(row);
   }
   if(rows.length<pageSize||rows.some(row=>row.slot<coverageStartSlot)){complete=true;break;}
   before=rows.at(-1).signature;
  }
  if(!complete)return unavailable('history-page-limit');
  const relevant=references.filter(row=>row.slot>=coverageStartSlot);
  if(!relevant.length){
   // A missing account at a finalized bank plus a complete archive with no
   // activity throughout this window proves absence, rather than inferring
   // an opening balance from a current positive or allocated account.
   const closing=await connection.getAccountInfoAndContext(account,{commitment:'finalized',minContextSlot:coverageStartSlot});
   if(closing?.value!==null||!integer(closing?.context?.slot)||closing.context.slot<coverageStartSlot)return unavailable('absent-account-bank-evidence-unavailable');
   const head=await connection.getSignaturesForAddress(account,{limit:1},'finalized');
   if(!Array.isArray(head)||head[0]?.signature!==references[0]?.signature||head[0]?.slot!==references[0]?.slot)return unavailable('closing-history-head-changed');
   return{schemaVersion:1,status:'verified',cluster,genesisHash:SOLANA_GENESIS[cluster],address:account.toBase58(),asset:'SOL',
    scope:'complete-finalized-account-history-since-launch',coverageStartSlot,accountAbsent:true,
    openingLamports:'0',inflowLamports:'0',outflowLamports:'0',closingLamports:'0',firstSlot:null,
    closingSlot:closing.context.slot,firstAvailableBlock:firstAvailable,transactions:[],checkedAt:new Date().toISOString()};
  }
  let balance=null,opening=null,inflow=0n,outflow=0n;const transactions=[];
  for(const reference of relevant.toReversed()){
   const tx=await connection.getTransaction(reference.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
   if(!tx?.meta||tx.slot!==reference.slot||tx.transaction?.signatures?.[0]!==reference.signature)return unavailable('transaction-proof-unavailable');
   const message=tx.transaction.message;
   const keys=[...(message.accountKeys||message.staticAccountKeys||[]),...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])].map(key);
   if(new Set(keys).size!==keys.length)return unavailable('transaction-account-keys-invalid');
   const index=keys.indexOf(account.toBase58()),pre=tx.meta.preBalances?.[index],post=tx.meta.postBalances?.[index];
   if(index<0||!integer(pre)||!integer(post))return unavailable('opening-or-transaction-balance-gap');
   if(balance===null){opening=BigInt(pre);balance=opening;}
   if(BigInt(pre)!==balance)return unavailable('opening-or-transaction-balance-gap');
   const delta=BigInt(post)-BigInt(pre);if(delta>=0n)inflow+=delta;else outflow-=delta;balance=BigInt(post);
   transactions.push({signature:reference.signature,slot:tx.slot,failed:tx.meta.err!==null,preLamports:String(pre),postLamports:String(post),deltaLamports:String(delta)});
  }
  const closing=await connection.getBalanceAndContext(account,{commitment:'finalized',...(references.length?{minContextSlot:references[0].slot}:{})});
  if(!integer(closing?.context?.slot)||!integer(closing?.value)||references.length&&closing.context.slot<references[0].slot||BigInt(closing.value)!==balance)return unavailable('closing-bank-mismatch');
  const head=await connection.getSignaturesForAddress(account,{limit:1},'finalized');
  if(!Array.isArray(head)||head[0]?.signature!==references[0]?.signature||head[0]?.slot!==references[0]?.slot)return unavailable('closing-history-head-changed');
  return{schemaVersion:1,status:'verified',cluster,genesisHash:SOLANA_GENESIS[cluster],address:account.toBase58(),asset:'SOL',
   scope:'complete-finalized-account-history-since-launch',coverageStartSlot,openingLamports:String(opening),inflowLamports:String(inflow),outflowLamports:String(outflow),closingLamports:String(balance),
   firstSlot:relevant.at(-1).slot,closingSlot:closing.context.slot,firstAvailableBlock:firstAvailable,transactions,checkedAt:new Date().toISOString()};
 }catch{return unavailable('finalized-account-evidence-unavailable');}
}
