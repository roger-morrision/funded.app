import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {PublicKey,Transaction,SystemInstruction} from '@solana/web3.js';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {readProgramDataEvidence} from '../../server/automatic-reward-chain.mjs';
import {deriveAgencyPolicyV3,agencyDiscriminator} from '../../agency-mint-router-v3.js';import {decodeAgencyRules} from '../../agency-rules-v3.js';
import {verifyPumpMigrationTransaction} from '../../server/community-snapshot.mjs';import {verifyCleanupBaseReceipt} from './community-cleanup-journal.mjs';
import {verifyPositiveCommunityDrop} from './community-positive-proof.mjs';import {validateCommunityRunState} from './community-runner-envelope.mjs';
import {DEVNET_GENESIS_HASH,PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
export const ABORTED_BK_RUN=Object.freeze({mint:'BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB',wallet:'HZdygnYG7QzGnUsWB9oJSQzGVLDknzf8hvc4f5ELTQbV',
 funder:'47W7HSNkRYeTax4FeeVeDnFK747BCzhtFzeBSz9zgyhc',programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,
 fundingSignature:'5tijxub3UjkNwGKTRxvYQxrq6xAgqBGEFukvRcu8msVEj4zNDbrDJRBHwfW7mqt6hNAPaoVj4t4phAihjJ3tWF4p',fundingSlot:530822356,fundedLamports:'398000000',
 buySignature:'46wCpJgL9YGNccpqKWiD4YifLKjmDasyZVw3rgL4ZToCxy6kDuot6jnXGQK6jr8tuqwXD7YjwEP7kwD3PfbbuGqK',buySlot:530825646,
 migrationSignature:'2noR3f8HZFMgDNkr2Pb117EfXKaUqr3aMaqd8w2iNELNHRwN2vKDMxLpU2kVc6PsM7bq8HN3yqrNDpzZsm7Fza4h',migrationSlot:530825656,migrationBlockTime:1796733654,
 windowSeconds:300,expiresAt:1796733954});
export function assertCleanupAuthorization({abortedRun,localRevision,env=process.env}){
 const name=abortedRun?'QA_COMMUNITY_ABORTED_CLEANUP_APPROVED':'QA_COMMUNITY_CLEANUP_APPROVED';
 assert.equal(env[name],localRevision,`Explicit ${abortedRun?'aborted-run':'positive'} cleanup GO for the committed local revision is required.`);
}
export async function verifyAbortedCleanupEvidence({connection,forensic,original,originalStateHash,currentRevision,readProgramProof=readProgramDataEvidence}){
 const f=forensic;assert(f&&typeof f==='object'&&!Array.isArray(f));
 assert(f.status==='raw-archive-unavailable'&&f.airdropVerified===false&&f.rawArchiveAvailable===false&&f.cluster==='devnet','An honest unverified forensic bundle is required.');
 assert(!Object.hasOwn(f,'independentArchivePath'),'An absent raw archive cannot be relabeled as a positive witness.');
 for(const [name,value] of Object.entries(ABORTED_BK_RUN))assert.deepEqual(f[name],value,`Aborted-run ${name} differs from the original QA run.`);
 assert.equal(f.currentDeployedRevision,currentRevision);assert(/^[a-f0-9]{40}$/.test(f.originalRevision));assert.equal(f.originalStateSha256,originalStateHash);
 validateCommunityRunState(original);assert(original.mint===f.mint&&original.wallet===f.wallet&&original.revision===f.originalRevision);
 assert(original.completed.fund===f.fundingSignature&&original.completed.buy===f.buySignature&&original.completed.migration===f.migrationSignature);
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);const program=await readProgramProof(connection,new PublicKey(f.programId));assert(program.account?.executable===true&&program.sha256===f.programDataSha256,'The current program hash differs.');
 const policy=deriveAgencyPolicyV3(new PublicKey(f.programId),new PublicKey(f.mint)).address,info=await connection.getAccountInfo(policy,'finalized'),bytes=Buffer.from(info?.data||[]);
 assert(info?.owner.equals(new PublicKey(f.programId))&&info.executable===false&&bytes.length===663&&bytes.subarray(0,8).equals(agencyDiscriminator('MintAgencyPolicyV3'))&&bytes.subarray(8,40).equals(new PublicKey(f.mint).toBuffer()));
 const rules=decodeAgencyRules(bytes,623);assert.equal(rules.source,'on-chain-snapshot');assert.equal(rules.communityWindowSeconds,f.windowSeconds);assert.deepEqual(rules.marketCapUsd,[1,2]);assert.equal(rules.promotionIntervalSeconds,300);
 const rows=Object.values(original.wires),fund=rows.filter(row=>row.label==='fund'),buy=rows.filter(row=>row.label==='buy:trade');assert.equal(fund.length,1);assert.equal(buy.length,1);
 assert.equal(fund[0].signature,f.fundingSignature);assert.equal(buy[0].signature,f.buySignature);
 for(const row of rows){
  assert(row.attempted);const signed=Transaction.from(Buffer.from(row.transactionBase64,'base64')),status=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];
  const tx=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});verifyCleanupBaseReceipt({row:{...row,wallet:String(signed.feePayer)},tx,status});
  if(row.label==='fund'){
   assert.equal(tx.slot,f.fundingSlot);assert.equal(String(signed.feePayer),f.funder);assert.equal(signed.instructions.length,1);const transfer=SystemInstruction.decodeTransfer(signed.instructions[0]);
   assert.equal(String(transfer.fromPubkey),f.funder);assert.equal(String(transfer.toPubkey),f.wallet);assert.equal(BigInt(transfer.lamports),BigInt(f.fundedLamports));
   const keys=tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys,index=keys.findIndex(key=>String(key)===f.wallet);assert(index>0);assert.equal(tx.meta.postBalances[index]-tx.meta.preBalances[index],Number(f.fundedLamports));
   assert.equal(tx.meta.preBalances[0]-tx.meta.postBalances[0],Number(f.fundedLamports)+tx.meta.fee);
  }else assert.equal(String(signed.feePayer),f.wallet,'Only the private QA graduator may own original spending.');
  if(row.label==='buy:trade')assert.equal(tx.slot,f.buySlot);
 }
 const transaction=await connection.getTransaction(f.migrationSignature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await connection.getSignatureStatuses([f.migrationSignature],{searchTransactionHistory:true})).value?.[0];
 assert(transaction?.meta?.err===null&&status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===transaction.slot);
 const message=transaction.transaction.message,keys=message.staticAccountKeys||message.accountKeys;assert(message.header.numRequiredSignatures===1);assert.deepEqual(transaction.transaction.signatures,[f.migrationSignature]);
 assert(nacl.sign.detached.verify(message.serialize(),bs58.decode(f.migrationSignature),keys[0].toBytes()),'The original migration signature is invalid.');
 const count=keys.length+(transaction.meta.loadedAddresses?.writable?.length||0)+(transaction.meta.loadedAddresses?.readonly?.length||0);
 assert(transaction.meta.preBalances.length===count&&transaction.meta.postBalances.length===count);for(const value of [...transaction.meta.preBalances,...transaction.meta.postBalances,transaction.meta.fee])assert(Number.isSafeInteger(value)&&value>=0);
 const migration=verifyPumpMigrationTransaction({transaction,launchMint:f.mint});assert.equal(migration.slot,f.migrationSlot);assert.equal(transaction.blockTime,f.migrationBlockTime);assert.equal(f.expiresAt,transaction.blockTime+rules.communityWindowSeconds);
 const tip=await connection.getSlot('finalized'),time=await connection.getBlockTime(tip);assert(Number.isSafeInteger(tip)&&tip>f.migrationSlot&&Number.isSafeInteger(time)&&time>=f.expiresAt,'The authentic original window has not expired.');
 return {status:'raw-archive-unavailable',airdropVerified:false,expiredAt:f.expiresAt,migrationSignature:f.migrationSignature,migrationSlot:f.migrationSlot};
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const restore=v=>Array.isArray(v)?v.map(restore):v&&typeof v==='object'?Object.keys(v).length===1&&typeof v.$bytes==='string'?Buffer.from(v.$bytes,'base64'):Object.fromEntries(Object.entries(v).map(([k,x])=>[k,restore(x)])):v;
export async function loadCleanupEligibility({connection,bundleFile,directory,deployedRevision,abortedRun}){
 const bundleBytes=await readFile(bundleFile),bundle=JSON.parse(bundleBytes),originalBytes=await readFile(join(directory,'state.json')),original=validateCommunityRunState(JSON.parse(originalBytes));
 if(abortedRun){const acceptance=await verifyAbortedCleanupEvidence({connection,forensic:bundle,original,originalStateHash:hash(originalBytes),currentRevision:deployedRevision});
  return {original,originalBytes,acceptance,binding:{abortedCleanup:true,airdropVerified:false,forensicBundleHash:hash(bundleBytes)}};
 }
 assert(bundle.record?.mint===ABORTED_BK_RUN.mint&&bundle.expectedProgramId===PROGRAM_ID&&bundle.expectedHash===PROGRAM_DATA_SHA256&&bundle.deployedRevision===deployedRevision);
 const independentArchive=restore(JSON.parse(await readFile(bundle.independentArchivePath,'utf8'))),positive=await verifyPositiveCommunityDrop({...bundle,independentArchive,connection});assert(positive.paymentCount===positive.recipientCount&&positive.recipientCount>0);
 assert(original.mint===ABORTED_BK_RUN.mint&&original.revision===deployedRevision&&original.completed.capture===true&&original.completed.buy&&original.completed.migration);
 return {original,originalBytes,acceptance:{status:'positive-verified',airdropVerified:true},binding:{positiveBundleHash:hash(bundleBytes)}};
}
