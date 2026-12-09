import assert from 'node:assert/strict';import {readFile,lstat,realpath,rename} from 'node:fs/promises';import {join,dirname} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {PublicKey,ComputeBudgetProgram} from '@solana/web3.js';import bs58 from 'bs58';import nacl from 'tweetnacl';
import {createAutomaticPayoutVerifier} from '../../server/x-auto-payouts.mjs';import {rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {parseCycleFields} from '../../server/reward-account-codec.mjs';import {bitmapPaid,rewardDiscriminator} from '../../server/reward-rent.mjs';
import {rewardPayoutProof} from '../../server/reward-payout-evidence.mjs';import {buildRewardManifest,createRewardCycleId} from '../../reward-merkle.js';
import {fenceRewardLedgerDirectory} from '../../server/reward-store-durability.mjs';import {validateCleanupState} from './community-cleanup-journal.mjs';
import {ABORTED_BK_RUN} from './community-aborted-cleanup.mjs';import {DEVNET_GENESIS_HASH} from './config.mjs';
const AUTHORITY='7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y';
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const amount=value=>{assert(typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value));return BigInt(value);};
const safe=value=>{assert(Number.isSafeInteger(value)&&value>=0);return BigInt(value);};
export function parseCleanupCreditOptions(flags,{action}){
 const result={abortedRun:false,incomingHolderBundleFile:null,archiveEmptyState:false},seen=new Set();
 for(let i=0;i<flags.length;i++){const flag=flags[i];assert(!seen.has(flag),'Duplicate cleanup option.');seen.add(flag);
  if(flag==='--aborted-run')result.abortedRun=true;
  else if(flag==='--archive-empty-state')result.archiveEmptyState=true;
  else if(flag==='--incoming-holder-credit'||flag==='--incoming-reward-credit'){assert(!result.incomingHolderBundleFile,'Incoming credit aliases are mutually exclusive.');const file=flags[++i];assert(typeof file==='string'&&file.length>0&&!file.startsWith('--'),'Incoming holder proof bundle is required.');result.incomingHolderBundleFile=file;}
  else assert.fail('Unknown cleanup option.');
 }
 assert(!result.incomingHolderBundleFile||result.abortedRun,'Incoming holder credits are limited to this explicit aborted QA cleanup.');
 assert(!result.archiveEmptyState||result.abortedRun&&action==='reconcile','Empty cleanup-state archival requires aborted reconcile.');return result;
}
export function pacedReads(connection){
 let tail=Promise.resolve(),last=0;const methods=new Set(['getGenesisHash','getAccountInfo','getAccountInfoAndContext','getTransaction','getParsedTransaction','getSignatureStatuses','getSignaturesForAddress','getBlockSignatures']);
 return new Proxy(connection,{get(target,name){const value=Reflect.get(target,name,target);if(typeof value!=='function')return value;
  if(!methods.has(name))return value.bind(target);return async(...args)=>{const turn=tail.then(async()=>{await new Promise(resolve=>setTimeout(resolve,Math.max(0,last+500-Date.now())));last=Date.now();});tail=turn.catch(()=>{});await turn;return value.apply(target,args);};}});
}
export async function verifyCleanupHolderCredits({bundle,connection,verifierFactory=createAutomaticPayoutVerifier,paced=true}){
 assert(plain(bundle)&&bundle.version===1&&bundle.scope==='production-holder-credit'&&bundle.cluster==='devnet');
 assert(bundle.mint===ABORTED_BK_RUN.mint&&bundle.wallet===ABORTED_BK_RUN.wallet&&bundle.programId===ABORTED_BK_RUN.programId
  &&bundle.approvedHash===ABORTED_BK_RUN.programDataSha256&&bundle.authority===AUTHORITY,'Incoming credit scope differs from the selected QA wallet and deployment.');
 assert(plain(bundle.state)&&plain(bundle.ledger)&&plain(bundle.ledger.schedules)&&plain(bundle.ledger.rewardPools));assert(Array.isArray(bundle.credits)&&bundle.credits.length>0&&bundle.credits.length<=8);
 const signatures=new Set(),entitlements=new Set(),poolIds=new Set(),selected=[];
 for(const credit of bundle.credits){
  assert(plain(credit)&&typeof credit.signature==='string'&&bs58.decode(credit.signature).length===64&&Number.isSafeInteger(credit.slot)&&credit.slot>0&&amount(credit.amountLamports)>0n);
  assert(!signatures.has(credit.signature),'Duplicate incoming transaction.');signatures.add(credit.signature);
  const schedule=bundle.ledger.schedules[credit.scheduleId];assert(plain(schedule)&&schedule.id===credit.scheduleId&&schedule.kind==='holder'&&schedule.asset==='SOL'&&schedule.mint===bundle.mint&&schedule.status==='paid'&&schedule.receiptMode==='bitmap');
  const manifest=schedule.manifest;assert(plain(manifest)&&manifest.asset==='SOL');
  assert.equal(manifest.cycleId,createRewardCycleId({mint:bundle.mint,kind:'holder',asset:'SOL',periodStart:schedule.periodStart,periodEnd:schedule.cutoffAt}));
  assert(Array.isArray(manifest.leaves)&&manifest.leaves.length>0);manifest.leaves.forEach((leaf,index)=>assert.equal(leaf.index,index));
  const rebuilt=buildRewardManifest({cycleId:manifest.cycleId,asset:'SOL',allocations:manifest.leaves.map(leaf=>({recipient:leaf.recipient,amount:leaf.amount}))});assert.deepEqual(rebuilt,manifest);
  const leaves=manifest.leaves.filter(leaf=>leaf.recipient===bundle.wallet);assert.equal(leaves.length,1);const leaf=leaves[0],payment=schedule.payments?.[bundle.wallet];
  assert(leaf.amount===credit.amountLamports&&payment?.signature===credit.signature&&payment.amount===leaf.amount&&payment.amountReceived===leaf.amount&&payment.bitmap===true&&payment.status==='paid'&&payment.finalized===true&&payment.balanceDeltaVerified===true);
  const addresses=rewardAddresses({programId:bundle.programId,authority:AUTHORITY,mint:bundle.mint,cycleId:manifest.cycleId});assert.equal(schedule.cycle,String(addresses.cycle));assert.equal(credit.cycle,schedule.cycle);assert.equal(payment.payment,schedule.cycle);
  const entitlement=`${schedule.cycle}:${leaf.index}:${bundle.wallet}`;assert(!entitlements.has(entitlement),'Duplicate incoming entitlement.');entitlements.add(entitlement);
  assert(Array.isArray(schedule.poolIds)&&schedule.poolIds.length>0&&new Set(schedule.poolIds).size===schedule.poolIds.length);let funded=0n;
  for(const id of schedule.poolIds){assert(id.startsWith('v3:')&&!poolIds.has(id),'Duplicate or unsupported holder source.');poolIds.add(id);const pool=bundle.ledger.rewardPools[id],source=id.slice(3),collection=bundle.state.collections?.[source],settlement=bundle.state.v3Settlements?.[source];
   assert(pool?.kind==='holder'&&pool.asset==='SOL'&&pool.mint===bundle.mint&&pool.status==='assigned'&&pool.scheduleId===schedule.id&&pool.balanceDeltaVerified===true);
   assert(collection?.mint===bundle.mint&&collection.signature===source&&collection.scope==='per-mint-v3'&&collection.cluster==='devnet'&&collection.programId===bundle.programId&&collection.onchainVerified===true&&collection.status==='collected');
   assert(settlement?.mint===bundle.mint&&settlement.collectionSignature===source&&settlement.status==='finalized');funded+=amount(pool.amount);
  }
  const remainder=amount(String(schedule.remainderAmount??'0'));assert(remainder<BigInt(manifest.leaves.length));assert.equal(funded,amount(manifest.totalAmount)+remainder);selected.push({credit,schedule,leaf,addresses});
 }
 const reader=paced?pacedReads(connection):connection;assert.equal(await reader.getGenesisHash(),DEVNET_GENESIS_HASH);
 const verifier=verifierFactory({connection:reader,programId:bundle.programId,authority:AUTHORITY,approvedHash:bundle.approvedHash}),proofs=[];let total=0n;
 for(const {credit,schedule,leaf,addresses} of selected){
  const verified=await verifier.verifyAutomaticPayout({mint:bundle.mint,recipient:bundle.wallet,signature:credit.signature,kind:'holder',scheduleId:schedule.id,receiptId:schedule.cycle},{state:bundle.state,rewardState:bundle.ledger});
  assert(verified.mint===bundle.mint&&verified.recipient===bundle.wallet&&verified.payoutKind==='holder'&&verified.receiptId===schedule.cycle&&verified.amountLamports===credit.amountLamports&&verified.netLamports===credit.amountLamports);
  assert(verified.proofs?.length===1&&verified.proofs[0].signature===credit.signature&&verified.proofs[0].slot===credit.slot&&verified.proofs[0].verified===true&&verified.proofs[0].cluster==='devnet'&&verified.proofs[0].commitment==='finalized');
  const tx=await reader.getTransaction(credit.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await reader.getSignatureStatuses([credit.signature],{searchTransactionHistory:true})).value?.[0];
  assert(tx?.meta?.err===null&&status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===tx.slot&&tx.slot===credit.slot&&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>=schedule.payoutAt);assert.deepEqual(tx.transaction.signatures,[credit.signature]);
  const message=tx.transaction.message,staticKeys=message.accountKeys||message.staticAccountKeys,keys=[...staticKeys,...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])];
  assert(message.header.numRequiredSignatures===1&&String(staticKeys[0])===AUTHORITY&&nacl.sign.detached.verify(message.serialize(),bs58.decode(credit.signature),staticKeys[0].toBytes()));
  assert(tx.meta.preBalances?.length===keys.length&&tx.meta.postBalances?.length===keys.length);tx.meta.preBalances.forEach(safe);tx.meta.postBalances.forEach(safe);
  assert(safe(tx.meta.fee)>0n);const expected=new Map(keys.map(key=>[String(key),0n])),add=(key,n)=>{assert(expected.has(String(key)));expected.set(String(key),expected.get(String(key))+n);};add(AUTHORITY,-safe(tx.meta.fee));
  for(const ix of message.instructions||message.compiledInstructions){if(keys[ix.programIdIndex].equals(ComputeBudgetProgram.programId))continue;assert.equal(String(keys[ix.programIdIndex]),bundle.programId);
   const data=Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data),accounts=Array.from(ix.accounts||ix.accountKeyIndexes,i=>String(keys[i]));assert(data.subarray(0,8).equals(rewardDiscriminator('global','payout_bitmap_sol'))&&accounts[3]===schedule.cycle);
   const paid=schedule.manifest.leaves.find(v=>v.index===data.readUInt32LE(16)&&v.recipient===accounts[4]);assert(paid&&String(data.readBigUInt64LE(8))===paid.amount);add(addresses.vault,-amount(paid.amount));add(paid.recipient,amount(paid.amount));
  }
  keys.forEach((key,index)=>assert.equal(safe(tx.meta.postBalances[index])-safe(tx.meta.preBalances[index]),expected.get(String(key)),'Holder transaction contains an unexplained native movement.'));
  const proof=rewardPayoutProof(tx,{program:new PublicKey(bundle.programId),cycle:addresses.cycle,vault:addresses.vault,manifest:schedule.manifest,leaf,bitmap:true});assert(proof?.finalized&&proof.balanceDeltaVerified&&proof.signature===credit.signature&&proof.amount===credit.amountLamports);
  const account=await reader.getAccountInfo(addresses.cycle,'finalized'),cycle=parseCycleFields(account);assert(account?.owner.equals(new PublicKey(bundle.programId))&&cycle?.bitmap&&bitmapPaid(cycle.bitmap,leaf.index));
  for(const [name,value]of Object.entries({vault:String(addresses.vault),cycleId:schedule.manifest.cycleId,root:schedule.manifest.root,asset:'SOL',totalAmount:schedule.manifest.totalAmount,leafCount:schedule.manifest.leaves.length,cutoffAt:schedule.cutoffAt,payoutAt:schedule.payoutAt}))assert.equal(cycle[name],value);
  assert.equal(cycle.distributedAmount,schedule.manifest.totalAmount);const vi=keys.findIndex(k=>k.equals(addresses.vault));assert(vi>=0);
  proofs.push({signature:credit.signature,slot:credit.slot,amountLamports:credit.amountLamports,scheduleId:schedule.id,cycle:schedule.cycle,index:leaf.index,sourcePoolIds:schedule.poolIds,vaultDebitLamports:String(safe(tx.meta.preBalances[vi])-safe(tx.meta.postBalances[vi]))});total+=amount(credit.amountLamports);
 }
 return {totalLamports:String(total),credits:proofs};
}
export async function archiveEmptyCleanupState({directory,expected,assertHeld,verifiedIncomingCredits=[]}){
 await assertHeld();const root=await realpath(directory),path=join(root,'cleanup-state.json'),info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink()&&dirname(await realpath(path))===root);
 const bytes=await readFile(path),state=validateCleanupState(JSON.parse(bytes));assert.equal(Object.keys(state.actions).length,0,'A journal containing signed originals must never be moved.');
 const fields=new Set(['version','mint','wallet','funder','localRevision','deployedRevision','originalStateHash','positiveBundleHash','forensicBundleHash','abortedCleanup','airdropVerified','genuineRaw','tokenProgram','decimals','originalSpentLamports','originalNetworkLamports','incomingHolderBundleHash','incomingHolderCredits','actions']);
 assert(Object.keys(state).every(key=>fields.has(key)),'Unknown cleanup journal fields require operator investigation.');
 if(Object.hasOwn(state,'incomingHolderCredits')){assert(Array.isArray(state.incomingHolderCredits));for(const credit of state.incomingHolderCredits)assert(verifiedIncomingCredits.some(verified=>{try{assert.deepEqual(credit,verified);return true;}catch{return false;}}),'Prior incoming credit must be independently reproved before archival.');}
 const noWire=(value,incoming=false)=>{if(Array.isArray(value))value.forEach(child=>noWire(child,incoming));else if(value&&typeof value==='object')for(const[key,child]of Object.entries(value)){
  assert(!['transactionBase64','signedTransaction','wire'].includes(key)&&(!['signature'].includes(key)||incoming),'Signed-original evidence prevents empty archival.');noWire(child,incoming||key==='incomingHolderCredits');}};noWire(state);
 for(const [key,value]of Object.entries(expected))assert.deepEqual(state[key],value,'Empty cleanup journal belongs to a different run.');assert(/^[a-f0-9]{40}$/.test(state.localRevision));
 const digest=createHash('sha256').update(bytes).digest('hex'),name=`cleanup-state.empty.${state.localRevision}.${digest}.${randomUUID()}.json`,target=join(root,name);assert.equal(dirname(target),root);
 await assertHeld();assert((await readFile(path)).equals(bytes),'Empty cleanup journal changed before archival.');await rename(path,target);await fenceRewardLedgerDirectory(root);assert((await readFile(target)).equals(bytes));return {archivedBasename:name,sha256:digest};
}
