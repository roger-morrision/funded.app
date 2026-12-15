import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {verifyFeeRouterAccount} from '../fee-router.js';
import {verifyMintAutomationV3} from '../mint-automation-v3.js';
import {deriveTokenClaimV3,decodeTokenClaimV3,buildTokenSettlementInstruction} from '../mint-router-v3-token.js';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {loadFinalizedPairedBonusSettlement} from './daily-bonus-paired-settlement.mjs';
import {pairedClaimDigest,pairedClaimUnits,verifyPairedClaimSignature,requirePairedClaimIntent,requirePairedClaimOriginal,
 requirePairedQuoteAccount,requirePairedTokenAccount,requirePairedRewardVault,requirePairedLedgerAccount,pairedClaimPolicyHash} from './paired-claim-intent.mjs';
import {verifyPairedClaimNativeCosts} from './paired-claim-costs.mjs';
import {pairedXPhase,verifyPairedXNativeState} from './paired-x-phases.mjs';

const verified=new WeakMap(),key=v=>new PublicKey(v),goodSlot=(v,n)=>Number.isSafeInteger(v)&&v>=n;
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
const owned=(a,i)=>a&&a.owner.equals(key(i.programId))&&a.executable===false;
export function requireVerifiedPairedPhase(proof,pins){
 const value=verified.get(proof);assert(value,'Actual verified paired native proof capability required.');
 assert(pins&&Object.getPrototypeOf(pins)===Object.prototype&&['generationId','intentHash','phase','wireHash','signature'].every(k=>Object.hasOwn(pins,k))&&Object.keys(pins).every(k=>['generationId','intentHash','phase','wireHash','signature','messageHash'].includes(k)));
 for(const [k,v]of Object.entries(pins))assert.equal(value[k],v,'Verified paired proof original differs.');return freeze(structuredClone(value));
}
export function requireVerifiedPairedXFunding(proof,intent){
 const value=verified.get(proof),{intentHash}=requirePairedClaimIntent(intent);
 assert(intent.kind==='x'&&value?.phase==='funding'&&value.generationId===intent.generationId&&value.intentHash===intentHash,'Native paired X funding capability required.');
 return requireVerifiedPairedPhase(proof,{generationId:intent.generationId,intentHash,phase:'funding',wireHash:value.wireHash,signature:value.signature});
}
async function finalized(connection,signature,minimum){
 const [tx,statuses]=await Promise.all([connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),connection.getSignatureStatuses([signature],{searchTransactionHistory:true})]);
 const status=statuses?.value?.[0];assert(statuses?.value?.length===1&&tx?.meta?.err===null&&status?.err===null&&status.confirmationStatus==='finalized'&&goodSlot(tx.slot,minimum)&&status.slot===tx.slot&&goodSlot(statuses.context?.slot,tx.slot),'Exact finalized paired original unavailable.');return tx;
}
function tokenMovements(tx,i,amount,version){
 const keys=tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys;
 assert(!(tx.meta.loadedAddresses?.writable?.length||tx.meta.loadedAddresses?.readonly?.length),'Unexpected paired loaded keys.');
 const index=a=>{const n=keys.findIndex(k=>String(k)===a);assert(n>=0);return n;},source=index(i.addresses.sourceToken),dest=index(i.addresses.recipientToken);
 function map(rows){assert(Array.isArray(rows));const m=new Map();for(const r of rows){assert(Number.isSafeInteger(r.accountIndex)&&r.accountIndex>=0&&r.accountIndex<keys.length&&!m.has(r.accountIndex));pairedClaimUnits(r.uiTokenAmount?.amount);m.set(r.accountIndex,r);}return m;}
 const pre=map(tx.meta.preTokenBalances),post=map(tx.meta.postTokenBalances);
 const requireRow=(r,owner)=>assert(r&&r.mint===i.quoteMint&&r.owner===owner&&r.programId===i.tokenProgram&&r.uiTokenAmount.decimals===i.decimals,'Paired transaction-local token identity differs.');
 requireRow(pre.get(source),i.addresses.sourceOwner);requireRow(post.get(source),i.addresses.sourceOwner);requireRow(post.get(dest),i.addresses.recipientOwner);
 // V2 checks positive System prefunds against the exact creation CPIs in
 // verifyPairedClaimNativeCosts before it can publish any proof.
 if(pre.has(dest))requireRow(pre.get(dest),i.addresses.recipientOwner);
 else assert(version===2||tx.meta.preBalances[dest]===0,'Missing existing destination token metadata.');
 assert(BigInt(pre.get(source).uiTokenAmount.amount)-BigInt(post.get(source).uiTokenAmount.amount)===amount&&BigInt(post.get(dest).uiTokenAmount.amount)-BigInt(pre.get(dest)?.uiTokenAmount.amount||'0')===amount,'Exact paired token spendable delivery differs.');
 for(const n of new Set([...pre.keys(),...post.keys()]))if(n!==source&&n!==dest)assert(pairedClaimDigest(pre.get(n)??null)===pairedClaimDigest(post.get(n)??null),'Unrelated token movement.');
}
function receipt(account,i){
 const b=Buffer.from(account?.data||[]);assert(owned(account,i)&&b.length===121&&b.subarray(0,8).equals(disc('MintWithdrawalV3'))&&b.subarray(8,40).toString('hex')===i.withdrawalId&&String(key(b.subarray(40,72)))===i.mint&&b[72]===i.category&&String(key(b.subarray(73,105)))===i.addresses.recipientOwner&&b.readBigUInt64LE(105)===BigInt(i.amountUnits)&&b.readBigInt64LE(113)>0n,'Immutable paired withdrawal receipt differs.');
}
function approval(account,i){
 const b=Buffer.from(account?.data||[]),[,bump]=PublicKey.findProgramAddressSync([Buffer.from('mint-token-approval-v3'),key(i.mint).toBuffer(),key(i.quoteMint).toBuffer(),Buffer.from(i.withdrawalId,'hex')],key(i.programId));
 assert(owned(account,i)&&b.length===124&&b.subarray(0,8).equals(disc('MintWithdrawalApprovalV3'))&&b.subarray(8,40).toString('hex')===i.withdrawalId&&String(key(b.subarray(40,72)))===i.mint&&b[72]===i.category&&b[73]===i.beneficiary&&String(key(b.subarray(74,106)))===i.wallet&&b.readBigUInt64LE(106)===BigInt(i.amountUnits)&&b[114]===1&&b[115]===bump&&b.readBigInt64LE(116)>0n,'Consumed paired approval differs.');
}
async function sources(connection,i,minimum,get){
 for(const source of i.sourceMembership){
  const address=deriveTokenClaimV3(i.programId,i.mint,i.quoteMint,Buffer.from(source.id,'hex'));
  const read=await connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:minimum});assert(goodSlot(read.context?.slot,minimum)&&owned(read.value,i));
  const claim=decodeTokenClaimV3(read.value.data);assert(claim.claimId===source.id&&claim.mint===i.mint&&pairedClaimDigest(Buffer.from(read.value.data))===source.allocationHash&&claim.categoryQuoteRaw[i.category]>=BigInt(source.amountUnits),'Paired source allocation receipt differs.');
  const tx=await finalized(connection,source.signature,1),message=tx.transaction.message;assert(tx.slot<=minimum,'Paired source postdates the payment.');
  assert(!(tx.meta.loadedAddresses?.writable?.length||tx.meta.loadedAddresses?.readonly?.length));
  assert(message.accountKeys&&tx.transaction.signatures.length===message.header.numRequiredSignatures&&tx.transaction.signatures[0]===source.signature);
  tx.transaction.signatures.forEach((s,n)=>verifyPairedClaimSignature(message.serialize(),bs58.decode(s),message.accountKeys[n]));
  const decoded=Transaction.populate(message,tx.transaction.signatures),wanted=buildTokenSettlementInstruction({programId:i.programId,mint:i.mint,quoteMint:i.quoteMint,tokenProgram:i.tokenProgram,authority:i.authority,claimId:Buffer.from(source.id,'hex'),amount:claim.totalQuoteRaw,agency:true});
  const same=ix=>String(ix.programId)===String(wanted.programId)&&ix.data.equals(wanted.data)&&ix.keys.length===wanted.keys.length&&ix.keys.every((k,n)=>String(k.pubkey)===String(wanted.keys[n].pubkey)&&k.isSigner===wanted.keys[n].isSigner&&k.isWritable===wanted.keys[n].isWritable);
  assert(decoded.instructions.filter(same).length===1,'Paired source native settlement differs.');
  const n=message.accountKeys.findIndex(k=>k.equals(address));assert(n>=0&&tx.meta.preBalances[n]===0&&Number.isSafeInteger(tx.meta.postBalances[n])&&tx.meta.postBalances[n]>0,'Source receipt was not created by its exact signature.');
  const proofConnection=Object.create(connection);proofConnection.getAccountInfo=async a=>{
   if(String(a)===String(address))return read.value;
   assert([i.quoteMint,i.addresses.ledger].includes(String(a)),'Unreviewed source account read.');return get(String(a));
  };
  for(const row of [...(tx.meta.preTokenBalances||[]),...(tx.meta.postTokenBalances||[])]){pairedClaimUnits(row.uiTokenAmount?.amount);assert(row.programId===i.tokenProgram&&row.uiTokenAmount?.decimals===i.decimals,'Paired source token program/decimals differ.');}
  await loadFinalizedPairedBonusSettlement({connection:proofConnection,transaction:tx,signature:source.signature,programId:i.programId,mint:i.mint,quoteMint:i.quoteMint,authority:i.authority,feePayer:i.authority,agency:true});
  await finalizedRewardProgramContext({connection,cluster:'devnet',programId:i.programId,expectedProgramDataSha256:i.programDataSha256,transactionSlot:tx.slot});
 }
}
// Historical backing only; a plain result cannot satisfy generation admission,
// signing/transport reservations or the opaque finalized-phase proof validator.
export async function verifyPairedClaimSourceEvidence(options){
 try{
  const connection=options.connection,intent=structuredClone(options.intent),before=structuredClone(options.before),{intentHash}=requirePairedClaimIntent(intent);
  assert(Number.isSafeInteger(before.slot)&&before.slot>=intent.contextSlot&&await connection.getGenesisHash()===intent.genesisHash);
  const addresses=[intent.quoteMint,intent.policyAddress,intent.addresses.ledger,intent.addresses.global];
  const read=await connection.getMultipleAccountsInfoAndContext(addresses.map(key),{commitment:'finalized',minContextSlot:before.slot});
  assert(goodSlot(read.context?.slot,before.slot)&&read.value?.length===addresses.length);const accounts=new Map(addresses.map((a,n)=>[a,read.value[n]])),get=a=>accounts.get(a);
  requirePairedQuoteAccount(get(intent.quoteMint),intent);assert.equal(pairedClaimPolicyHash(get(intent.policyAddress),intent),intent.policyHash);
  const {ledger}=requirePairedLedgerAccount(get(intent.addresses.ledger),intent,get(intent.policyAddress));
  assert(intent.sourceMembership.reduce((n,s)=>n+BigInt(s.amountUnits),0n)<=ledger.paid[intent.category]);
  const global=await verifyFeeRouterAccount({programId:intent.programId,connection:{getAccountInfo:async()=>get(intent.addresses.global)}});assert(global.verified&&String(global.authority)===intent.authority);
  await sources(connection,intent,before.slot,get);
  return freeze({version:1,intentHash,sourceMembershipHash:pairedClaimDigest(intent.sourceMembership),preparationSlot:before.slot,accountContextSlot:read.context.slot,financialAdmission:false});
 }catch{return null;}
}
async function verify(options){
 const {connection,phase}=options,intent=structuredClone(options.intent),before=structuredClone(options.before),original=structuredClone(options.original),expectedContext=structuredClone(options.expectedContext);
 const {intentHash}=requirePairedClaimIntent(intent),saved=requirePairedClaimOriginal({intent,phase,before,original});assert(saved.cryptographicallyComplete,'Native paired proof requires every original signature.');
 for(const f of ['cluster','genesisHash','programId','programDataSha256','authority'])assert.equal(expectedContext?.[f],intent[f],'Expected paired native context differs.');
 assert(await connection.getGenesisHash()===intent.genesisHash);
 const tx=await finalized(connection,saved.signature,before.slot);assert(Number.isSafeInteger(tx.blockTime)&&tx.blockTime>0,'Native paired block time required.');assert(Buffer.from(tx.transaction.message.serialize()).equals(saved.transaction.serializeMessage())&&tx.transaction.signatures.length===saved.transaction.signatures.length&&tx.transaction.signatures.every((s,n)=>s===bs58.encode(saved.transaction.signatures[n].signature)),'Finalized paired message/signatures differ.');
 assert(!(tx.meta.loadedAddresses?.writable?.length||tx.meta.loadedAddresses?.readonly?.length));
 const program=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:intent.programId,expectedProgramDataSha256:intent.programDataSha256,transactionSlot:tx.slot});
 const addresses=[...new Set([intent.quoteMint,intent.policyAddress,intent.automationAddress,intent.addresses.global,intent.addresses.ledger,intent.addresses.sourceToken,intent.addresses.recipientToken,intent.addresses.withdrawal,intent.addresses.approval,intent.addresses.rewardVault,...(pairedXPhase(phase)?Object.values(before.pairedX.context.addresses):[])])];
 const read=await connection.getMultipleAccountsInfoAndContext(addresses.map(key),{commitment:'finalized',minContextSlot:Math.max(tx.slot,program.programDataContextSlot)});assert(goodSlot(read.context?.slot,Math.max(tx.slot,program.programDataContextSlot))&&read.value?.length===addresses.length);
 const accounts=new Map(addresses.map((a,n)=>[a,read.value[n]])),get=a=>accounts.get(a);
 requirePairedQuoteAccount(get(intent.quoteMint),intent);assert.equal(pairedClaimPolicyHash(get(intent.policyAddress),intent),intent.policyHash);
 const global=await verifyFeeRouterAccount({programId:intent.programId,connection:{getAccountInfo:async()=>get(intent.addresses.global)}});assert(global.verified&&String(global.authority)===intent.authority);
 if(phase==='automation'||phase==='funding')assert(get(intent.automationAddress)?.executable===false&&verifyMintAutomationV3(get(intent.automationAddress),{programId:intent.programId,mint:intent.mint,creator:intent.creator,policy:intent.policyAddress,recipients:intent.recipients}));
 if(phase==='vault'||intent.kind==='x'&&phase==='funding')requirePairedRewardVault(get(intent.addresses.rewardVault),intent);
 let downstream={};
 if(pairedXPhase(phase)){
  downstream=await verifyPairedXNativeState({connection,intent,phase,before,original,expectedContext,tx,get});
  const c=before.pairedX.context;
  if(phase==='payout')tokenMovements(tx,{...intent,addresses:{sourceToken:c.addresses.vaultToken,sourceOwner:c.addresses.vault,recipientToken:c.addresses.destination,recipientOwner:intent.wallet}},BigInt(intent.amountUnits),before.version);
  else{
   assert.deepEqual(tx.meta.preTokenBalances,tx.meta.postTokenBalances,'Paired X setup unexpectedly moved tokens.');
   const keys=saved.transaction.compileMessage().accountKeys.map(String);
   for(const r of tx.meta.preTokenBalances||[]){assert(keys[r.accountIndex]===c.addresses.vaultToken&&r.owner===c.addresses.vault&&r.mint===intent.quoteMint&&r.programId===intent.tokenProgram&&r.uiTokenAmount?.decimals===intent.decimals);pairedClaimUnits(r.uiTokenAmount.amount);}
  }
 }
 else if(phase==='funding'){
  receipt(get(intent.addresses.withdrawal),intent);if(intent.kind==='referral')approval(get(intent.addresses.approval),intent);
  requirePairedTokenAccount(get(intent.addresses.sourceToken),intent,intent.addresses.sourceToken,intent.addresses.sourceOwner);
  requirePairedTokenAccount(get(intent.addresses.recipientToken),intent,intent.addresses.recipientToken,intent.addresses.recipientOwner);
  const {ledger:l}=requirePairedLedgerAccount(get(intent.addresses.ledger),intent,get(intent.policyAddress));
  assert(l.mint===intent.mint&&l.quoteMint===intent.quoteMint&&l.withdrawn[intent.category]>=BigInt(intent.withdrawnAnchorUnits)+BigInt(intent.amountUnits));
  if(intent.kind!=='referral')assert(l.released[intent.kind==='x'?2:0]>=BigInt(intent.releasedAnchorUnits)+BigInt(intent.amountUnits));
  tokenMovements(tx,intent,BigInt(intent.amountUnits),before.version);await sources(connection,intent,tx.slot,get);
 }else assert(!(tx.meta.preTokenBalances?.length||tx.meta.postTokenBalances?.length),'Setup unexpectedly moved tokens.');
 const costs=verifyPairedClaimNativeCosts({intent,phase,before,transaction:saved.transaction,meta:tx.meta});
 const value={version:1,generationId:intent.generationId,intentHash,phase,messageHash:saved.messageHash,wireHash:saved.wireHash,signature:saved.signature,
  transactionSlot:tx.slot,blockTime:tx.blockTime,programDataContextSlot:program.programDataContextSlot,accountContextSlot:read.context.slot,
  amountUnits:phase==='funding'||phase==='payout'?intent.amountUnits:'0',quoteMint:intent.quoteMint,tokenProgram:intent.tokenProgram,recipientOwner:phase==='payout'?intent.wallet:intent.addresses.recipientOwner,recipientTokenAccount:phase==='payout'?before.pairedX.context.addresses.destination:intent.addresses.recipientToken,costs,...downstream};
 const {programDataContextSlot,accountContextSlot,...immutable}=value;value.proofHash=pairedClaimDigest(immutable);const proof=Object.freeze({});verified.set(proof,freeze(value));return proof;
}
export async function verifyPairedClaimPhase(options){try{return await verify(options);}catch{return null;}}
