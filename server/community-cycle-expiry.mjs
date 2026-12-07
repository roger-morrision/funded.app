import assert from 'node:assert/strict';import {PublicKey,VersionedTransaction} from '@solana/web3.js';import {TOKEN_2022_PROGRAM_ID,unpackAccount} from '@solana/spl-token';
import {CYCLE_APPROVAL as A,cycleDigest,cycleUnits as units,requireSavedCycleWire,verifyCurrentCycle} from './community-cycle-compensation.mjs';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
export const CYCLE_EXPIRY_MARGIN=150;
const prefix=phase=>phase.cycle.payouts.slice(0,phase.payout.index);
function snapshotState({phase,row,proof}){
 assert.equal(phase.kind,'payout');requireSavedCycleWire({phase,row});const tx=VersionedTransaction.deserialize(Buffer.from(row.wire,'base64'));assert.equal(row.blockhash,tx.message.recentBlockhash);
 assert(Number.isSafeInteger(row.lastValidBlockHeight)&&row.lastValidBlockHeight>0&&row.lastValidBlockHeight<Number.MAX_SAFE_INTEGER-CYCLE_EXPIRY_MARGIN);
 assert.equal(proof.version,1);assert.equal(proof.kind,'finalized-expired-unlanded-cycle-payout-v1');assert.equal(proof.phaseId,phase.id);assert.equal(proof.signature,row.signature);assert.equal(proof.blockhash,row.blockhash);assert.equal(proof.lastValidBlockHeight,row.lastValidBlockHeight);
 assert(Number.isSafeInteger(proof.expiryFloorSlot)&&proof.expiryFloorSlot>0&&Number.isSafeInteger(row.beforeSlot)&&proof.expiryFloorSlot>=row.beforeSlot);assert(Number.isSafeInteger(proof.expiryFloorBlockHeight)&&proof.expiryFloorBlockHeight>row.lastValidBlockHeight+CYCLE_EXPIRY_MARGIN);
 for(const name of ['validityContextSlot','statusContextSlot','accountContextSlot'])assert(Number.isSafeInteger(proof[name])&&proof[name]>=proof.expiryFloorSlot);
 assert.equal(proof.blockhashValid,false);assert.equal(proof.signatureStatus,null);assert.equal(proof.finalizedTransaction,null);assert.equal(proof.paymentAbsent,true);assert.equal(proof.paymentAddress,phase.payout.payment);
 const expectedPrefix=prefix(phase);assert.deepEqual(proof.knownPaidPrefixIds,expectedPrefix.map(p=>p.originalAllocationId));assert.equal(units(proof.knownPaidAmount),expectedPrefix.reduce((s,p)=>s+units(p.amountBaseUnits),0n));
 const map=new Map(),addresses={vault:phase.vault,reserve:phase.cycle.reserve,cycle:phase.cycle.cycle,source:phase.cycle.source};
 for(const [role,address]of Object.entries(addresses)){const a=proof.snapshot?.[role];assert(a&&a.address===address&&a.executable===false&&Number.isSafeInteger(a.lamports)&&a.lamports>=0&&typeof a.dataBase64==='string'&&a.dataBase64.length<1024);const data=Buffer.from(a.dataBase64,'base64');assert.equal(data.toString('base64'),a.dataBase64);map.set(address,{...a,owner:new PublicKey(a.owner),data});}
 verifyCurrentCycle(phase.cycle,map,proof.knownPaidAmount);const sourceInfo=map.get(phase.cycle.source);assert(sourceInfo.owner.equals(TOKEN_2022_PROGRAM_ID));const source=unpackAccount(new PublicKey(phase.cycle.source),sourceInfo,TOKEN_2022_PROGRAM_ID);assert(source.isInitialized&&!source.isFrozen&&source.owner.equals(new PublicKey(phase.vault))&&source.mint.equals(new PublicKey(phase.cycle.mint)));assert.equal(source.delegate,null);
 assert.equal(source.amount,units(phase.cycle.sourceBalanceBaseUnits)-units(proof.knownPaidAmount));return proof;
}
export const validateExpiredCycleProof=options=>snapshotState(options);
export async function proveExpiredCyclePayout({phase,row,connection,inspect,knownPaidAmount,knownPaidPrefixIds}){
 assert.equal(phase.kind,'payout','Only payout attempts may expire-replace');requireSavedCycleWire({phase,row});assert.equal(row.blockhash,VersionedTransaction.deserialize(Buffer.from(row.wire,'base64')).message.recentBlockhash);
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);const floor=await connection.getEpochInfo({commitment:'finalized'});assert(Number.isSafeInteger(floor.absoluteSlot)&&floor.absoluteSlot>0&&Number.isSafeInteger(floor.blockHeight)&&floor.blockHeight>row.lastValidBlockHeight+CYCLE_EXPIRY_MARGIN,'Finalized expiry margin is unavailable');
 const [validity,status,transaction]=await Promise.all([connection.isBlockhashValid(row.blockhash,{commitment:'finalized',minContextSlot:floor.absoluteSlot}),connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true}),connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]);
 assert.equal(validity.value,false,'Prior blockhash is still valid');assert(Array.isArray(status.value)&&status.value.length===1);assert.equal(status.value[0],null,'Prior signature is present');assert.equal(transaction,null,'Prior finalized transaction is present');
 const bank=await inspect(floor.absoluteSlot);assert.equal(bank.map.get(phase.payout.payment),null,'Canonical payout payment exists');
 const snapshot={};for(const [role,address]of Object.entries({vault:phase.vault,reserve:phase.cycle.reserve,cycle:phase.cycle.cycle,source:phase.cycle.source})){const a=bank.map.get(address);assert(a);snapshot[role]={address,owner:String(a.owner),executable:a.executable,lamports:a.lamports,dataBase64:Buffer.from(a.data).toString('base64')};}
 return snapshotState({phase,row,proof:{version:1,kind:'finalized-expired-unlanded-cycle-payout-v1',phaseId:phase.id,signature:row.signature,blockhash:row.blockhash,lastValidBlockHeight:row.lastValidBlockHeight,expiryFloorSlot:floor.absoluteSlot,expiryFloorBlockHeight:floor.blockHeight,validityContextSlot:validity.context?.slot,statusContextSlot:status.context?.slot,accountContextSlot:bank.slot,knownPaidAmount,knownPaidPrefixIds,snapshot,paymentAddress:phase.payout.payment,paymentAbsent:true,blockhashValid:false,signatureStatus:null,finalizedTransaction:null}});
}
export async function authorizeExpiredCycleReplacement({phase,row,proof,archive,save}){
 snapshotState({phase,row,proof});assert.notEqual(row.status,'finalized');const previous=row.expiredAttempts||[];assert(Array.isArray(previous));
 const {expiredAttempts,...old}=row;const body={...old,status:'expired-unlanded',negativeProof:proof,previousAttemptSignatures:previous.filter(p=>p.signature!==row.signature).map(p=>p.signature),archivedAt:new Date().toISOString()};
 const reference=await archive(body);assert(/^[a-f0-9]{64}$/.test(reference.archiveHash)&&/^[a-f0-9]{64}$/.test(reference.negativeProofHash));const item={signature:row.signature,maxCostLamports:row.maxCostLamports,...reference},found=previous.find(p=>p.signature===row.signature);if(found)assert.deepEqual(found,item,'Existing retirement reference changed');
 const authorized={...row,status:'replacement-authorized',expiredAttempts:found?previous:[...previous,item]};await save(authorized);return authorized;
}
export function archivedCycleLiability(records){let total=0n;const seen=new Set();for(const row of records)for(const item of row.expiredAttempts||[]){assert(!seen.has(item.signature),'Repeated expired attempt');seen.add(item.signature);total+=units(item.maxCostLamports);}return total;}
export function cycleAttemptLiability({records,proofs,archives,except}){let total=0n;for(const a of archives.values())total+=units(a.maxCostLamports);for(const [id,row]of records)if(id!==except&&!archives.has(row.signature))total+=units(proofs.get(id)?.costLamports??row.maxCostLamports);return total;}
export async function persistExpiredCycleArchive({phase,row,body,archivePath,read,write}){
 const existing=await read(),record=existing||body;assert.equal(record.status,'expired-unlanded');assert.equal(record.planHash,A.hash);assert.equal(record.signature,row.signature);assert.equal(record.wire,row.wire);assert.equal(record.maxCostLamports,row.maxCostLamports);
 validateExpiredCycleProof({phase,row:record,proof:record.negativeProof});assert.deepEqual(record.previousAttemptSignatures,(row.expiredAttempts||[]).filter(p=>p.signature!==row.signature).map(p=>p.signature));
 if(!existing)await write(record);
 return{record,reference:{archivePath,archiveHash:cycleDigest(JSON.stringify(record)),negativeProofHash:cycleDigest(JSON.stringify(record.negativeProof))}};
}
