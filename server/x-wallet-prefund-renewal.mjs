import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PublicKey,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {allocationAuditHash as hash} from './allocation-audit-hash.mjs';
import {prepareWalletPaidClaim,verifyWalletPaidClaim} from './wallet-paid-claim.mjs';
import {assertXPrefundingContext,xPrefundingStageTransaction} from './x-wallet-prefund-proof.mjs';
import {X_WALLET_MAX_PRIORITY} from './x-wallet-reward-proof.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {presignXWalletDraft} from './x-wallet-presign.mjs';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const safe=value=>Number.isSafeInteger(value)&&value>=0;
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const BUCKET='v3CreatorRewardFunding',PHASE='funding';
const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
const manifest=freeze(JSON.parse(readFileSync(new URL('../config/devnet-x-approval-renewals.json',import.meta.url),'utf8')));
const sourceManifest=context=>({mint:context.intent.mint,creator:context.intent.creator,sourceVault:context.intent.sourceVault,
 recipient:context.intent.recipient,withdrawal:context.intent.withdrawal,fundingId:context.intent.fundingId,
 totalAmountLamports:context.intent.amountLamports,sources:context.intent.sources});
const facts=(state,context)=>({launch:state.launches?.[context.intent.mint],members:context.intent.sources.map(({source})=>({source,
 collection:state.collections?.[source],settlement:state.v3Settlements?.[source],funding:state[BUCKET]?.[source],claim:state.v3XClaims?.[source]}))});
function rejectArchivedInput(input,admission){
 if(!input?.walletSignedTransaction){assert(input?.walletApprovalId!==admission.priorWalletApprovalId,'The archived approval cannot be reused.');return;}
 assert(input.walletApprovalId!==admission.priorWalletApprovalId,'The archived approval cannot be reused.');
 const bytes=Buffer.from(input.walletSignedTransaction,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===input.walletSignedTransaction);
 const tx=Transaction.from(bytes);
 assert(digest(bytes)!==admission.priorWalletWireSha256&&digest(tx.serializeMessage())!==admission.priorMessageHash
  &&(!tx.signature||bs58.encode(tx.signature)!==admission.priorWalletSignature),'An archived wallet original cannot approve a renewed draft.');
}
function lineage(record,a){
 if(!record.approvalRenewalUse&&!record.approvalRenewalArchive)return false;
 const use=record.approvalRenewalUse,archive=record.approvalRenewalArchive;
 const prior=a.priorRenewalLineage;
 if(prior&&use?.admissionId===prior.admissionId){
  assert(Array.isArray(archive)&&archive.length===prior.archiveLength&&hash(archive)===prior.archiveHash&&hash(use)===prior.useHash,'The pinned predecessor renewal changed.');
  return false;
 }
 assert(Array.isArray(archive)&&archive.length===(prior?prior.archiveLength:0)+1&&use?.admissionId===a.admissionId);
 if(prior)assert(hash(archive.slice(0,-1))===prior.archiveHash,'The predecessor archive changed.');
 const entry=archive.at(-1),old=entry.original;assert(entry.admissionId===a.admissionId);
 assert(hash(old)===a.priorAttemptHash&&digest(Buffer.from(old.walletSignedTransaction,'base64'))===a.priorWalletWireSha256
  &&entry.originalHash===a.priorAttemptHash&&use.originalHash===a.priorAttemptHash);
 const active=record.attempts?.funding;
 // After the renewal, the phase transport may replace its co-signed draft near expiry (never a signed original).
 if(active?.walletApprovalId!==use.walletApprovalId){
  assert(!active||(active.contextHash===a.contextHash&&active.phase===PHASE&&active.presign&&active.walletApprovalId!==a.priorWalletApprovalId),'The renewed X approval changed.');
  return true;
 }
 assert(active?.contextHash===a.contextHash&&active.phase===PHASE&&active.walletApprovalId===use.walletApprovalId
  &&hex(use.requestHash)&&hash(active.request)===use.requestHash&&active.walletApprovalId!==a.priorWalletApprovalId);
 return true;
}
function original(state,record,context,a){
 assertXPrefundingContext(context);assert(hash(sourceManifest(context))===hash(a.sourceManifest));
 assert(hash(record)===a.priorEnvelopeHash&&Object.keys(record.attempts||{}).length===1&&record.attempts.funding);
 const old=record.attempts.funding;
 assert(old.state==='wallet-approved'&&old.phase===PHASE&&old.contextHash===context.hash&&old.walletApprovalId===a.priorWalletApprovalId
  &&hash(old)===a.priorAttemptHash&&hash(old.request)===a.priorRequestHash&&!old.signingToken&&!old.transactionBase64&&!old.transportIntent&&!old.signature);
 assert(typeof old.walletSignedTransaction==='string'&&old.walletSignedTransaction.length<=2400);
 const bytes=Buffer.from(old.walletSignedTransaction,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===old.walletSignedTransaction&&digest(bytes)===a.priorWalletWireSha256);
 const expected=xPrefundingStageTransaction({context,phase:PHASE}),tx=verifyWalletPaidClaim({signedTransaction:old.walletSignedTransaction,instructions:expected.instructions,wallet:context.wallet,authority:context.authority});
 assert(tx.signatures.length===2&&String(tx.signatures[0].publicKey)===context.wallet&&String(tx.signatures[1].publicKey)===context.authority
  &&tx.signatures[1].signature===null&&bs58.encode(tx.signature)===a.priorWalletSignature&&digest(tx.serializeMessage())===a.priorMessageHash&&tx.recentBlockhash===a.priorActualBlockhash);
 assert(old.request.maximumNetworkFeeLamports===String(10000+X_WALLET_MAX_PRIORITY)&&old.request.maximumPriorityFeeLamports===String(X_WALLET_MAX_PRIORITY)
  &&old.request.maximumWalletDebitLamports===String(10000+X_WALLET_MAX_PRIORITY)&&old.request.quotedNetworkFeeLamports==='10000'
  &&safe(old.rentLamports)&&old.rentLamports>0&&old.request.authorityAccountRentLamports===String(old.rentLamports));
 assert(hash({contextHash:context.hash,phase:PHASE,transaction:old.request.transaction,feeLamports:10000,rentLamports:old.rentLamports})===old.walletApprovalId);
 for(const member of a.memberRecordHashes){const row=state[BUCKET]?.[member.source];
  assert(row&&hash(row)===member.hash&&row.status==='awaiting-wallet-signature'&&!row.signature&&!row.signedTransaction&&!row.xWalletFeeProofs
   &&!state.v3XClaims?.[member.source],'The original source record changed.');}
 for(const member of context.intent.sources){const s=state.v3Settlements?.[member.source],c=state.collections?.[member.source];
  assert(s?.mint===a.mint&&s.status==='finalized'&&s.settlementSignature===member.settlementSignature
   &&hash(s.allocationPlan)===member.allocationHash&&String(s.allocationPlan.creatorDirected?.xLamports)===member.amount
   &&c?.mint===a.mint&&c.signature===member.source&&c.cluster==='devnet'&&c.status==='collected'&&c.onchainVerified===true);}
 return{old,tx};
}
function readNativeFacts(...reads){
 return Promise.all(reads.map(read=>trackProcessOperation('x-prefund-renewal-rpc',()=>read())));
}
async function proveExpired(connection,context,tx,a,fresh){
 assert(await connection.getGenesisHash()===SOLANA_GENESIS.devnet);
 const floor=await connection.getSlot('finalized');assert(safe(floor)&&floor>0);
 const [statuses,receipt,valid,withdrawal]=await readNativeFacts(
  ()=>connection.getSignatureStatuses([a.priorWalletSignature],{searchTransactionHistory:true}),
  ()=>connection.getTransaction(a.priorWalletSignature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
  ()=>connection.isBlockhashValid(tx.recentBlockhash,{commitment:'finalized',minContextSlot:floor}),
  ()=>connection.getAccountInfoAndContext(new PublicKey(context.intent.withdrawal),{commitment:'finalized',minContextSlot:floor}));
 assert(Array.isArray(statuses?.value)&&statuses.value.length===1&&statuses.value[0]===null&&receipt===null
  &&valid?.value===false&&withdrawal?.value===null,'The expired original lacks exact native absence proof.');
 const confirmed=await connection.isBlockhashValid(tx.recentBlockhash,{commitment:'confirmed',minContextSlot:valid.context?.slot});
 const end=await connection.getSlot('finalized');
 const slots=[floor,statuses.context?.slot,valid.context?.slot,withdrawal.context?.slot,confirmed?.context?.slot,end];
 assert(confirmed?.value===false&&slots.every(slot=>safe(slot)&&slot>=floor)&&Math.max(...slots)-Math.min(...slots)<=128
  &&end>=valid.context.slot&&end>=withdrawal.context.slot,'Native expiry observations are incompatible.');fresh();
 return{genesisHash:context.genesisHash,signature:a.priorWalletSignature,actualBlockhash:tx.recentBlockhash,
  signatureAbsent:true,transactionAbsent:true,withdrawalAbsent:true,blockhashInvalid:true,slots};
}
async function freshDraft(connection,context,old,now,fresh,authority){
 const [latest,slot,rent,height]=await readNativeFacts(
  ()=>connection.getLatestBlockhash('confirmed'),()=>connection.getSlot('confirmed'),
  ()=>connection.getMinimumBalanceForRentExemption(121,'confirmed'),()=>connection.getBlockHeight('confirmed'));
 assert(safe(slot)&&slot>0&&safe(rent)&&rent>0&&rent<=old.rentLamports&&safe(height)
  &&safe(latest?.lastValidBlockHeight)&&latest.lastValidBlockHeight>height&&latest.blockhash!==old.blockhash);
 const expected=xPrefundingStageTransaction({context,phase:PHASE}),transaction=prepareWalletPaidClaim({instructions:expected.instructions,wallet:context.wallet,blockhash:latest.blockhash});
 const tx=Transaction.from(Buffer.from(transaction,'base64'));
 assert(tx.recentBlockhash!==Transaction.from(Buffer.from(old.walletSignedTransaction,'base64')).recentBlockhash);
 const [fee,balance,minimum,operator]=await readNativeFacts(()=>connection.getFeeForMessage(tx.compileMessage(),'confirmed'),
  ()=>connection.getBalance(new PublicKey(context.wallet),{commitment:'confirmed',minContextSlot:slot}),()=>connection.getMinimumBalanceForRentExemption(0,'confirmed'),
  ()=>connection.getBalance(new PublicKey(context.authority),{commitment:'confirmed',minContextSlot:slot}));
 assert(safe(fee?.value)&&fee.value===10000&&safe(fee.context?.slot)&&fee.context.slot>=slot&&safe(balance)&&safe(minimum)&&safe(operator)
  &&BigInt(balance)>=BigInt(fee.value)+BigInt(minimum)&&BigInt(operator)>=3000000000n+BigInt(rent));fresh();
 const walletApprovalId=hash({contextHash:context.hash,phase:PHASE,transaction,feeLamports:fee.value,rentLamports:rent});assert(walletApprovalId!==old.walletApprovalId);
 const request={mint:context.intent.mint,amountLamports:context.intent.amountLamports,plannedRewardLamports:context.intent.amountLamports,fundingVerified:false,
  fundingRecipient:context.intent.recipient,principalPayer:'category-vault',mode:'x-recipient-wallet-v1',walletApprovalId,phase:PHASE,
  recipient:context.wallet,wallet:context.wallet,feePayer:context.wallet,transaction,quotedNetworkFeeLamports:String(fee.value),
  maximumNetworkFeeLamports:String(10000+X_WALLET_MAX_PRIORITY),maximumPriorityFeeLamports:String(X_WALLET_MAX_PRIORITY),maximumWalletDebitLamports:String(10000+X_WALLET_MAX_PRIORITY),
  authorityAccountRentLamports:String(rent),authorityAccountRentItems:[{size:121,lamports:rent}],accountRentPayer:context.authority,
  message:`Your receiving wallet pays this funding transaction's network fee. Account rent is paid by the app authority; the gross reward is unchanged.`};
 const draft={version:1,schema:'x-recipient-wallet-original-v1',phase:PHASE,contextHash:context.hash,state:'awaiting-wallet',request,walletApprovalId,
  blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight,rentLamports:rent,createdAt:new Date(now()).toISOString()};
 // App signs first, like every other X phase: the wallet's approval is the last step. The funding
 // withdrawal account is created with `init` at a fixed address, so this original can never pay twice.
 if(authority){const signed=await presignXWalletDraft({connection,authority,transactionBase64:transaction,slot});fresh();
  request.authorityPresigned=true;request.transaction=signed.transaction;draft.presign=signed.presign;}
 return draft;
}

// Trusted internal factory permits synthetic signatures in offline fixtures.
// The app entry point below always uses the committed one-case public manifest;
// neither an HTTP body nor environment setting can supply an admission.
export function createXWalletPrefundingRenewal(admission){
 const a=freeze(structuredClone(admission));
 assert(a.schema==='devnet-exact-x-approval-renewal-v1'&&a.cluster==='devnet'&&a.phase===PHASE&&typeof a.admissionId==='string'
  &&['contextHash','priorWalletApprovalId','priorMessageHash','priorWalletWireSha256','priorAttemptHash','priorRequestHash','priorEnvelopeHash'].every(k=>hex(a[k]))
  &&a.sourceManifest?.totalAmountLamports==='812818'&&a.sourceManifest.sources.length===3&&a.memberRecordHashes.length===3);
 assert(new Set(a.sourceManifest.sources.map(s=>s.source)).size===3
  &&hash(a.memberRecordHashes.map(s=>s.source).sort())===hash(a.sourceManifest.sources.map(s=>s.source).sort())
  &&a.memberRecordHashes.every(s=>hex(s.hash))&&a.sourceManifest.sources.reduce((sum,s)=>sum+BigInt(s.amount),0n)===812818n);
 if(a.priorRenewalLineage){const p=a.priorRenewalLineage;assert(p.archiveLength===1&&typeof p.admissionId==='string'&&p.admissionId!==a.admissionId&&hex(p.useHash)&&hex(p.archiveHash),'Only one pinned predecessor renewal is admitted.');}
 return async function renew({context,store,connection,getRecord,assertCurrent,authorize,input={},readOuterUserFees,now=Date.now,authority=null}){
  // Exact scope before any renewal-specific read, parse, RPC or mutation.
  if(context?.cluster!=='devnet'||context.genesisHash!==SOLANA_GENESIS.devnet||context.wallet!==a.wallet
   ||context.intent?.mint!==a.mint||context.hash!==a.contextHash)return false;
  assertXPrefundingContext(context);assert(hash(sourceManifest(context))===hash(a.sourceManifest));
  const before=await store.read(),record=getRecord(before);rejectArchivedInput(input,a);
  for(const entry of record.approvalRenewalArchive||[])assert(input.walletApprovalId!==entry.original.walletApprovalId
   &&(!input.walletSignedTransaction||input.walletSignedTransaction!==entry.original.walletSignedTransaction),'An earlier archived approval cannot be reused.');
  if(lineage(record,a))return false;
  const {old,tx}=original(before,record,context,a);assert(!input.walletSignedTransaction&&!input.walletApprovalId,'Renewal needs a fresh unsigned wallet request.');
  if(readOuterUserFees)assert(typeof readOuterUserFees.captureRenewalGuard==='function','A captured outer X claim guard is required for renewal.');
  // Readiness precedes the native observations whose age is limited below.
  // The final readiness/session check and atomic original checks still run.
  let readinessTimer;
  try{
   await Promise.race([trackProcessOperation('x-prefund-renewal-readiness',()=>Promise.resolve().then(()=>assertCurrent())),new Promise((_resolve,reject)=>{
    readinessTimer=setTimeout(()=>reject(Error('Renewal readiness verification timed out.')),30000);
   })]);
  }finally{clearTimeout(readinessTimer);}
  assert(authorize());
  let expired=false,timer;
  const started=now(),fresh=()=>assert(!expired&&safe(now())&&now()>=started&&now()-started<=30000,'Renewal native facts expired.');
  const beforeHash=hash(facts(before,context));let proof,draft,assertOuterState;
  try{
   ({proof,draft}=await Promise.race([trackProcessOperation('x-prefund-renewal-native-facts',async()=>{
    fresh();
    if(readOuterUserFees){assertOuterState=await readOuterUserFees.captureRenewalGuard();assert(typeof assertOuterState==='function');fresh();}
    const proof=await proveExpired(connection,context,tx,a,fresh);fresh();
    const [draft]=await Promise.all([
     trackProcessOperation('x-prefund-renewal-draft',()=>freshDraft(connection,context,old,now,fresh,authority)),
     trackProcessOperation('x-prefund-renewal-authorization',()=>assertCurrent()),
    ]);
    fresh();await readOuterUserFees?.assertFreshAuthorization?.();fresh();assert(authorize());return{proof,draft};
   }),new Promise((_resolve,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('Renewal native facts expired.'));},30000);})]));
  }finally{clearTimeout(timer);}
  return store.update(state=>{
   fresh();assert(authorize());readOuterUserFees?.assertState?.(state);const current=getRecord(state);
   if(lineage(current,a))return false; // Another exact CAS already committed it.
   assertOuterState?.(state);
   assert(hash(facts(state,context))===beforeHash,'The original source snapshot changed during renewal.');original(state,current,context,a);
   const archive={admissionId:a.admissionId,originalHash:a.priorAttemptHash,original:structuredClone(old),nativeAbsence:proof,renewedAt:new Date(now()).toISOString()};
   const next={...structuredClone(current),approvalRenewalArchive:[...structuredClone(current.approvalRenewalArchive||[]),archive],approvalRenewalUse:{admissionId:a.admissionId,originalHash:a.priorAttemptHash,
    walletApprovalId:draft.walletApprovalId,requestHash:hash(draft.request)},attempts:{funding:structuredClone(draft)}};
   for(const member of context.intent.sources)state[BUCKET][member.source].xWalletPreFunding=structuredClone(next);
   return true;
  });
 };
}
export const renewExactDevnetXApproval=createXWalletPrefundingRenewal(manifest);
