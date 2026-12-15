// Selected Standard SOL only. A deployment pin is not financial admission.
import assert from 'node:assert/strict';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {developerLockAddresses,developerLockLaunchInstructions,decodeDeveloperLockInstruction} from '../developer-token-lock.js';
import {launchReserveAddresses} from '../launch-community-reserve.js';
import {verifyLaunchDeveloperLock} from './developer-token-lock.mjs';

export function standardDeveloperConfig({programId,programDataSha256},env){
 const pinned=configuredDevnetProgram('devnet',programId);
 if(!pinned||pinned.programDataSha256!==programDataSha256)return null;
 if(env&&(env.FUNDED_DEVELOPER_AUTO_RELEASE_ENABLED!=='true'||env.FUNDED_DEVELOPER_LOCK_PROGRAM_ID!==programId
  ||env.FUNDED_DEVELOPER_LOCK_PROGRAM_DATA_SHA256!==programDataSha256))return null;
 return {ready:true,cluster:'devnet',programId,programDataSha256,lockPeriodsSeconds:[...pinned.developerLockPeriodsSeconds]};
}

// Amount is read from the creator-signed lock, never inferred from a UI float.
// The caller re-compiles the entire purchase and compares original message bytes.
export function standardDeveloperPurchase({mint,creator,config,quoteId,lockSeconds,reserveBaseUnits,global,instructions}){
 if(lockSeconds===undefined)return {developerBaseUnits:0n,totalBaseUnits:reserveBaseUnits,escrow:[]};
 assert(config?.ready&&config.lockPeriodsSeconds.includes(lockSeconds),'Verified merged developer lock required.');
 const locks=instructions.filter(ix=>String(ix.programId)===config.programId&&decodeDeveloperLockInstruction(ix.data));
 assert.equal(locks.length,1,'One signed developer escrow required.');
 const {amount,lockSeconds:duration}=decodeDeveloperLockInstruction(locks[0].data);
 const totalBaseUnits=reserveBaseUnits+amount;
 assert(duration===lockSeconds&&amount>0n&&amount<=200000000000000n&&totalBaseUnits<=BigInt(String(global.initialRealTokenReserves)),
  'Developer allocation or duration exceeds the reviewed native purchase.');
 const escrow=developerLockLaunchInstructions({mint,creator,config,amount,quoteId,lockSeconds}),expected=escrow[1];
 assert(expected.data.equals(locks[0].data)&&expected.keys.length===locks[0].keys.length
  &&expected.keys.every((k,n)=>k.pubkey.equals(locks[0].keys[n].pubkey)),'Developer escrow nonce or beneficiary differs.');
 return {developerBaseUnits:amount,totalBaseUnits,escrow};
}

export async function finalizedStandardDeveloperLock({connection,proof,transaction,terms,config}){
 assert(config?.ready&&config.lockPeriodsSeconds.includes(terms.developerLockSeconds)&&proof.tokenProgram===String(TOKEN_2022_PROGRAM_ID)
  &&proof.feePayer===terms.creatorWallet&&proof.signature===terms.transaction&&proof.mint===terms.mint
  &&terms.feeRouterProgramId===config.programId&&terms.marketingAgency,'Signed Standard developer origin required.');
 const mint=proof.mint,creator=proof.feePayer,programId=config.programId;
 const reserve=launchReserveAddresses({mint,payer:creator,programId,authority:terms.feeRouterInitialAuthority});
 const addresses=developerLockAddresses({mint,creator,programId}),fundedTokens=terms.communityAllocation*10000000;
 const reader=Object.create(connection);
 reader.getAccountInfo=async address=>{
  const read=await connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:proof.slot});
  assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>=proof.slot&&read.value?.executable===false,'Finalized escrow account required.');
  return read.value;
 };
 const lock=await verifyLaunchDeveloperLock({connection:reader,proof,transaction,config,lockSeconds:terms.developerLockSeconds,
  reserve:{vault:String(reserve.vault),fundedTokens},serviceQuote:{id:terms.launchServiceFee.quoteId}});
 assert(lock.status==='funded'&&lock.creator===creator&&lock.mint===mint&&lock.lock===String(addresses.lock)
  &&lock.vault===String(addresses.vault),'Original creator escrow required.');
 const keys=[...transaction.transaction.message.staticAccountKeys,...(transaction.meta.loadedAddresses?.writable||[]),
  ...(transaction.meta.loadedAddresses?.readonly||[])].map(String);
 for(const [address,owner,amount] of [[reserve.destination,reserve.vault,String(BigInt(fundedTokens)*1000000n)],[addresses.vault,addresses.lock,lock.amount]]){
  const index=keys.indexOf(String(address)),rows=transaction.meta.postTokenBalances.filter(b=>b.accountIndex===index);
  assert(index>=0&&rows.length===1&&rows[0].mint===mint&&rows[0].owner===String(owner)&&rows[0].programId===String(TOKEN_2022_PROGRAM_ID)
   &&rows[0].uiTokenAmount.decimals===6&&rows[0].uiTokenAmount.amount===amount,'Exact developer and community Token-2022 balances required.');
 }
 // The lock can already have been released by another payer when setup or
 // publication resumes. Preserve issuance facts only. New releases separately
 // require the live, unreleased native lock and the full escrowed allocation.
 const {releasedAt,...purchase}=lock;
 return purchase;
}
