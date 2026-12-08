import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {buildCommunityManifest} from '../../community-merkle.js';
import {buildCommunityClaimInstruction,supportsProgramRecipients} from '../../server/community-claim-chain.mjs';
import {verifyPumpMigrationTransaction} from '../../server/community-snapshot.mjs';
import {verifyCommunityDelivery} from '../../server/community-delivery-proof.mjs';
import {readCommunityReserveStatus} from '../../server/community-reserve-status.mjs';
import {readProgramDataEvidence,rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {verifyCommunitySnapshotArchive} from '../../server/community-snapshot-archive.mjs';
import {DEVNET_GENESIS_HASH} from './config.mjs';

export function verifyIndependentCommunityCutoff({independentArchive,context,recordSnapshot}){
 // Each archive authenticates its own later raw bank and complete replay.
 // Only these two replay-provenance fields may differ at one eligibility cutoff.
 const verified=verifyCommunitySnapshotArchive(independentArchive,{context});
 const canonical=snapshot=>{
  assert(snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot));
  const {baseSlot,replayedBlocks,accounts,...cutoff}=snapshot;
  assert(Number.isSafeInteger(cutoff.slot)&&cutoff.slot>0&&Number.isSafeInteger(cutoff.blockTime)&&cutoff.blockTime>0);
  assert(cutoff.finalized===true&&cutoff.coverage==='finalized-exact-slot-v1'&&cutoff.source==='complete-finalized-base-plus-reverse-block-replay-v1');
  assert.equal(new PublicKey(cutoff.mint).toBase58(),cutoff.mint);
  assert(Number.isSafeInteger(baseSlot)&&baseSlot>=cutoff.slot&&baseSlot-cutoff.slot<=256&&Number.isSafeInteger(replayedBlocks)&&replayedBlocks>=0
   &&replayedBlocks<=baseSlot-cutoff.slot&&(baseSlot===cutoff.slot?replayedBlocks===0:replayedBlocks>0));
  const units=value=>{assert(typeof value==='string'&&/^[1-9]\d*$/.test(value));const amount=BigInt(value);assert(amount<=0xffffffffffffffffn);return amount;};
  const supply=units(cutoff.supplyBaseUnits),seen=new Set();assert(Array.isArray(accounts)&&accounts.length>0);let total=0n;
  const rows=accounts.map(row=>{assert(row&&typeof row==='object'&&!Array.isArray(row));assert.equal(new PublicKey(row.wallet).toBase58(),row.wallet);
   assert(!seen.has(row.wallet));seen.add(row.wallet);total+=units(row.balance);return {...row};}).sort((a,b)=>a.wallet.localeCompare(b.wallet));
  assert.equal(total,supply);return {...cutoff,accounts:rows};
 };
 assert.deepEqual(canonical(recordSnapshot),canonical(verified.snapshot),'Server and independent archives differ at the original complete eligibility cutoff.');
 return verified.snapshot;
}

// Only finalized transaction-specific proofs supplied by the live verifier may
// enter this accumulator. A count or a current recipient balance is insufficient.
export function fullPositiveCommunityDelivery({leaves,payments,claimedBaseUnits,reservedBaseUnits}){
 assert(Array.isArray(leaves)&&leaves.length>0,'A positive actual manifest is required.');
 assert(Array.isArray(payments)&&payments.length===leaves.length,'Every actual manifest recipient needs one payment proof.');
 const exact=value=>{assert.match(String(value),/^(0|[1-9]\d*)$/);return BigInt(value);};
 const wallets=new Set(),indices=new Set(),signatures=new Set(),accounts=new Set();let allocated=0n,delivered=0n;
 for(const leaf of leaves){
  assert(Number.isSafeInteger(leaf.index)&&leaf.index>=0&&!indices.has(leaf.index));indices.add(leaf.index);
  assert(!wallets.has(leaf.recipient));wallets.add(leaf.recipient);const amount=exact(leaf.amount);assert(amount>0n);allocated+=amount;
  const matching=payments.filter(row=>row.recipient===leaf.recipient);assert.equal(matching.length,1);
  const payment=matching[0];assert.equal(payment.index,leaf.index);assert.equal(payment.finalized,true);assert.equal(payment.balanceDeltaVerified,true);
  assert.equal(exact(payment.amount),amount);assert(Number.isSafeInteger(payment.slot)&&payment.slot>0);
  assert(!signatures.has(payment.signature)&&!accounts.has(payment.payment));signatures.add(payment.signature);accounts.add(payment.payment);delivered+=amount;
 }
 const reserved=exact(reservedBaseUnits),claimed=exact(claimedBaseUnits);
 assert.equal(claimed,allocated);assert.equal(delivered,allocated);assert(allocated<=reserved);
 return {recipientCount:leaves.length,paymentCount:payments.length,allocatedBaseUnits:String(allocated),claimedBaseUnits:String(claimed),
  reservedBaseUnits:String(reserved),roundingDustBaseUnits:String(reserved-allocated)};
}

// Read-only acceptance, using an exported immutable server record and a separately
// captured exact-slot snapshot. This function never signs, funds or prepares.
export async function verifyPositiveCommunityDrop({connection,launch,record,executions,independentArchive,
 expectedProgramId,expectedHash}){
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
 assert.equal(record.programId,expectedProgramId);assert.match(expectedHash,/^[a-f0-9]{64}$/);
 const program=await readProgramDataEvidence(connection,new PublicKey(expectedProgramId));
 assert.equal(program.account?.executable,true);assert.equal(program.sha256,expectedHash);
 assert.equal(launch.onchainVerified,true);assert.equal(launch.cluster,'devnet');assert.equal(launch.pumpFeeRoute?.programId,expectedProgramId);
 assert.equal(launch.communityAirdrop?.claim?.windowDays,30,'Dedicated acceptance requires the current 30-day policy.');
 assert.equal(record.snapshotBasis,'pump-migration');assert.equal(record.automaticDeliveryVersion,2);
 assert.equal(record.mint,launch.mint);assert.equal(record.creator,launch.creatorWallet);
 assert.equal(record.fundingSignature,launch.communityAirdrop?.reserve?.signature,'Original atomic launch reserve must fund the drop.');
 const reserve=await readCommunityReserveStatus({connection,programId:record.programId,authority:record.authority,fundingAuthority:launch.creatorWallet,
  mint:record.mint,reservedTokens:Number(launch.communityAirdrop.reservedTokens),fundingSignature:record.fundingSignature,
  expectedEligibilityMint:record.eligibilityMint,dropOpeningSignature:record.openingSignature});
 assert.equal(reserve.verified,true);assert(['drop-active','drop-closed'].includes(reserve.status));assert.equal(reserve.dropOpeningSignature,record.openingSignature);
 const migration=await connection.getTransaction(record.migrationSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const actual=verifyPumpMigrationTransaction({transaction:migration,launchMint:record.mint});
 assert.equal(actual.slot,record.snapshot.slot);assert.equal(migration.blockTime,record.snapshot.blockTime);
 assert(independentArchive,'Raw independently captured exact-bank evidence is required, not supplied normalized holder balances.');
 const context={cluster:'devnet',genesisHash:DEVNET_GENESIS_HASH,commitment:'finalized',programId:record.programId,authority:record.authority,
  launchMint:record.mint,eligibilityMint:record.eligibilityMint,migrationSignature:record.migrationSignature,creator:record.creator,
  fundingSignature:record.fundingSignature,snapshotBasis:'pump-migration',automaticDeliveryVersion:2,expectedProgramDataSha256:expectedHash,
  reservedBaseUnits:record.reservedBaseUnits,manifestRoot:record.manifest.root,snapshotHash:record.manifest.snapshotHash,
  claimWindowSeconds:record.manifest.claimWindowSeconds,expiresAt:record.manifest.expiresAt};
 const independentSnapshot=verifyIndependentCommunityCutoff({independentArchive,context,recordSnapshot:record.snapshot});
 assert.equal(record.manifest.expiresAt,migration.blockTime+30*86400,'Never extend or replace the genuine migration deadline.');
 const {vault}=rewardAddresses({programId:record.programId,authority:record.authority,mint:record.mint});
 const rebuilt=buildCommunityManifest({drop:record.manifest.drop,launchMint:record.mint,eligibilityMint:record.eligibilityMint,
  migrationSignature:record.migrationSignature,migrationSlot:actual.slot,migrationBlockTime:migration.blockTime,snapshot:independentSnapshot,
  amountBaseUnits:record.reservedBaseUnits,excludedWallets:[record.authority,String(vault),record.manifest.drop]});
 assert.equal(rebuilt.root,record.manifest.root);assert.equal(rebuilt.snapshotHash,record.manifest.snapshotHash);
 assert.deepEqual(rebuilt.leaves,record.manifest.leaves);assert.equal(reserve.merkleRoot,record.manifest.root);assert.equal(reserve.snapshotHash,record.manifest.snapshotHash);
 const payments=[];
 for(const leaf of rebuilt.leaves){
  const rows=executions.filter(row=>row.intent?.mint===record.mint&&row.intent.action===leaf.recipient&&row.status==='finalized');assert.equal(rows.length,1);
  const row=rows[0];assert.equal(row.intent.approvedHash,expectedHash);assert.equal(row.intent.programId,expectedProgramId);assert.equal(row.intent.cluster,'devnet');
  assert.equal(row.intent.authority,record.authority);assert.equal(row.intent.root,record.manifest.root);assert.equal(row.intent.snapshotHash,record.manifest.snapshotHash);
  const built=buildCommunityClaimInstruction({programId:record.programId,authority:record.authority,mint:record.mint,tokenProgram:record.tokenProgram,
   manifest:record.manifest,recipient:leaf.recipient,payer:record.authority,allowProgramRecipient:supportsProgramRecipients(record)});
  const proof=await verifyCommunityDelivery({connection,signature:row.signature,built,programId:record.programId,recipient:leaf.recipient,index:leaf.index});
  assert(proof?.finalized&&proof.balanceDeltaVerified);assert.equal(new PublicKey(proof.recipient).toBase58(),leaf.recipient);
  const status=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];
  assert.equal(status?.confirmationStatus,'finalized');assert.equal(status.err,null);assert.equal(status.slot,proof.slot);
  payments.push({...proof,index:leaf.index});
 }
 return {scope:'positive-current-policy-community-migration-delivery',mint:record.mint,migrationSignature:record.migrationSignature,migrationSlot:actual.slot,
  openingSignature:record.openingSignature,...fullPositiveCommunityDelivery({leaves:rebuilt.leaves,payments,claimedBaseUnits:reserve.claimedBaseUnits,
   reservedBaseUnits:record.reservedBaseUnits}),payments};
}
