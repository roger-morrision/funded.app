import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {qaSourceFinancialProjectionV4} from './devnet-qa-source-contract-v4.mjs';
import {QA_SOURCE_GENESIS, QA_SOURCE_META, qaSourceDigest} from './devnet-qa-source-fence.mjs';
import {verifyQaSourceHistory} from './devnet-qa-source-history-v4.mjs';

const BOUND=128, WINDOW=30_000;
const families=new Set(['collections','v3Settlements','v3BuybackOrders','v3CreatorWalletPayout','tickets','actors']);
const signatureOf=({bucket,key,row})=>bucket==='collections'?key:bucket==='v3Settlements'?row.settlementSignature:
 ['v3BuybackOrders','v3CreatorWalletPayout'].includes(bucket)?row.signature:null;

// Keep source joins intact. A component that itself exceeds the native proof
// bound is unavailable; pagination never discards a dependency to make it fit.
function partition(projection) {
 const nodes=[],sources=new Map();
 for(const [bucket,entries] of Object.entries(projection)) {
  if(['launch','alert'].includes(bucket))continue;
  assert(families.has(bucket)||Object.keys(entries).length===0,'Unsupported historical inventory family: '+bucket);
  for(const key of Object.keys(entries).sort()) {
   const node={bucket,key,row:entries[key],index:nodes.length};nodes.push(node);
   if(bucket==='collections')sources.set(key,node.index);
  }
 }
 const parents=nodes.map((_,index)=>index),signatures=new Map();
 const root=index=>{while(parents[index]!==index)index=parents[index];return index;};
 const join=(node,source)=>{
  assert(sources.has(source),'Historical source join is absent.');
  parents[root(node.index)]=root(sources.get(source));
 };
 for(const node of nodes) {
  const {bucket,key,row}=node,signature=signatureOf(node);
  if(signature) {
   const old=signatures.get(signature);
   assert(!old||bucket==='v3CreatorWalletPayout'&&old.bucket===bucket&&row.batch&&
    isDeepStrictEqual(old.row.batch,row.batch),'Duplicate historical native original.');
   signatures.set(signature,node);
  }
  if(bucket==='v3Settlements'||bucket==='v3CreatorWalletPayout')join(node,key);
  if(bucket==='v3CreatorWalletPayout'&&row.batch) {
   assert(Array.isArray(row.batch.sources)&&row.batch.sources.length,'Historical payout batch join is absent.');
   for(const member of row.batch.sources)join(node,member.source);
  }
  if(bucket==='v3BuybackOrders') {
   if(row.sourceKind==='aggregate-collections') {
    assert(Array.isArray(row.sourceBudgets)&&row.sourceBudgets.length,'Historical buyback source join is absent.');
    for(const member of row.sourceBudgets)join(node,member.source);
   } else join(node,row.collectionSignature??key);
  }
 }
 const alert=projection.alert;
 assert(alert===null||['complete','nothing-to-collect','no-fees'].includes(alert.status)||
  alert.status==='retryable-before-submission'&&alert.transactionSubmitted===false&&!alert.signature,
  'Historical collection lock is unresolved.');
 if(alert?.signature)assert(signatures.has(alert.signature),'Historical collection lock original is absent.');
 const groups=new Map();
 for(const node of nodes) {const id=root(node.index);if(!groups.has(id))groups.set(id,[]);groups.get(id).push(node);}
 const pages=[];let current=[];
 for(const group of groups.values()) {
  assert(group.length<=BOUND,'Historical joined component exceeds its native proof bound.');
  if(current.length+group.length>BOUND){pages.push(current);current=[];}
  current.push(...group);
 }
 if(current.length||!pages.length)pages.push(current);
 return {pages,totalRecords:nodes.length};
}

function pageState(projection,mint,nodes) {
 const state={launches:{[mint]:structuredClone(projection.launch)},alerts:{},
  communityExecutions:{[QA_SOURCE_META]:{tickets:{},actors:{}}}};
 for(const bucket of families)if(!['tickets','actors'].includes(bucket))state[bucket]={};
 for(const {bucket,key,row} of nodes) {
  const entries=['tickets','actors'].includes(bucket)?state.communityExecutions[QA_SOURCE_META][bucket]:state[bucket];
  entries[key]=structuredClone(row);
 }
 const alert=projection.alert;
 if(alert&&(!alert.signature||nodes.some(node=>signatureOf(node)===alert.signature)))
  state.alerts[`fee-collect:${mint}`]=structuredClone(alert);
 return state;
}

// Offline, read-only inventory, NOT an admission/quiescence proof. It cannot be
// passed to composite promotion: existing fresh same-snapshot 128/30s admission
// remains unchanged. Finalized originals may span several bounded observations;
// mutable state and genesis are re-read before and after every native page.
// Checkpoints are one-use same-factory capabilities, never caller JSON cursors.
export async function beginQaSourceHistoryInventory({readState,connection,deployment,mint,now=Date.now}) {
 assert(typeof readState==='function'&&typeof now==='function','Historical inventory readers required.');
 const time=()=>{const value=now();assert(Number.isSafeInteger(value)&&value>=0,'Historical checkpoint clock invalid.');return value;};
 const started=time(),snapshot=structuredClone(qaSourceFinancialProjectionV4(await readState(),mint));
 const stateHash=qaSourceDigest(snapshot),deploymentCopy=structuredClone(deployment),deploymentHash=qaSourceDigest(deploymentCopy);
 assert(deploymentCopy.cluster==='devnet'&&deploymentCopy.genesisHash===QA_SOURCE_GENESIS&&
  await connection.getGenesisHash()===deploymentCopy.genesisHash,'Historical inventory genesis differs.');
 const {pages,totalRecords}=partition(snapshot),tokens=new WeakMap(),signatures=new Set();
 let coveredRecords=0;
 const issue=(cursor,checkedAt)=>{const token=Object.freeze({});tokens.set(token,{cursor,checkedAt,used:false});return token;};
 const initialTime=time();assert(initialTime>=started&&initialTime-started<WINDOW,'Historical checkpoint is stale/ahead.');
 const checkpoint=issue(0,initialTime);
 async function recheck() {
  assert(qaSourceDigest(deployment)===deploymentHash,'Historical inventory deployment changed.');
  assert(qaSourceDigest(qaSourceFinancialProjectionV4(await readState(),mint))===stateHash,'Historical inventory snapshot changed.');
  assert(await connection.getGenesisHash()===deploymentCopy.genesisHash,'Historical inventory genesis changed.');
 }
 return Object.freeze({checkpoint,async readPage(token) {
  const record=tokens.get(token);
  assert(record&&!record.used,'Original unused historical page checkpoint required.');
  record.used=true;
  const pageStarted=time();assert(pageStarted>=record.checkedAt&&pageStarted-record.checkedAt<WINDOW,'Historical checkpoint is stale/ahead.');
  await recheck();
  const nodes=pages[record.cursor],proof=await verifyQaSourceHistory({state:pageState(snapshot,mint,nodes),
   connection,deployment:deploymentCopy,mint,now});
  await recheck();
  const checkedAt=time();assert(checkedAt>=pageStarted&&checkedAt-pageStarted<WINDOW,'Historical page proof window is stale/ahead.');
  for(const signature of proof.signatures) {assert(!signatures.has(signature),'Duplicate historical page original.');signatures.add(signature);}
  coveredRecords+=nodes.length;
  const next=record.cursor+1,complete=next===pages.length;
  assert(!complete||coveredRecords===totalRecords,'Historical inventory coverage gap.');
  return {schemaVersion:1,scope:'read-only-historical-original-inventory',status:complete?'complete':'partial',
   mint,genesisHash:deploymentCopy.genesisHash,projectionSha256:stateHash,deploymentSha256:deploymentHash,
   totalRecords,coveredRecords,pagesVerified:next,signatures:[...signatures].sort(),
   observationStartedAt:started,lastPageCheckedAt:checkedAt,checkpoint:complete?null:issue(next,checkedAt)};
 }});
}
