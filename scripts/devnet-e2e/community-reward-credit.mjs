import assert from 'node:assert/strict';import{PublicKey,ComputeBudgetProgram}from'@solana/web3.js';import bs58 from'bs58';import nacl from'tweetnacl';
import{verifyCleanupHolderCredits,pacedReads}from'./community-holder-credit.mjs';import{ABORTED_BK_RUN}from'./community-aborted-cleanup.mjs';import{DEVNET_GENESIS_HASH}from'./config.mjs';
import{createAutomaticPayoutVerifier}from'../../server/x-auto-payouts.mjs';import{dailyPaymentCandidates}from'../../server/daily-bonus-payment-history.mjs';
import{rewardAddresses}from'../../server/automatic-reward-chain.mjs';import{rewardPayoutProof}from'../../server/reward-payout-evidence.mjs';import{parseCycleFields}from'../../server/reward-account-codec.mjs';import{bitmapPaid,rewardDiscriminator}from'../../server/reward-rent.mjs';
const AUTHORITY='7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const amount=v=>{assert(typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v));return BigInt(v);},safe=v=>{assert(Number.isSafeInteger(v)&&v>=0);return BigInt(v);};
// The old holder-only bundle and journal proof shapes remain valid. New reward
// bundles explicitly distinguish a holder schedule from a Daily Bonus source.
export async function verifyCleanupRewardCredits({bundle,connection,verifierFactory=createAutomaticPayoutVerifier,paced=true}){
 if(bundle?.scope==='production-holder-credit')return verifyCleanupHolderCredits({bundle,connection,verifierFactory,paced});
 assert(plain(bundle)&&bundle.version===1&&bundle.scope==='production-reward-credit'&&bundle.cluster==='devnet');
 assert(bundle.mint===ABORTED_BK_RUN.mint&&bundle.wallet===ABORTED_BK_RUN.wallet&&bundle.programId===ABORTED_BK_RUN.programId&&bundle.approvedHash===ABORTED_BK_RUN.programDataSha256&&bundle.authority===AUTHORITY,'Incoming reward scope differs from the selected QA wallet and deployment.');
 assert(plain(bundle.state)&&plain(bundle.ledger)&&Array.isArray(bundle.credits)&&bundle.credits.length>0&&bundle.credits.length<=8);
 const signatures=new Set(),entitlements=new Set();for(const credit of bundle.credits){assert(plain(credit)&&['holder','bonus'].includes(credit.kind));assert(typeof credit.signature==='string'&&bs58.decode(credit.signature).length===64&&Number.isSafeInteger(credit.slot)&&credit.slot>0&&amount(credit.amountLamports)>0n);assert(!signatures.has(credit.signature),'Duplicate incoming reward transaction.');signatures.add(credit.signature);}
 const reader=paced?pacedReads(connection):connection;assert.equal(await reader.getGenesisHash(),DEVNET_GENESIS_HASH);let total=0n;const proofs=[];
 const holders=bundle.credits.filter(c=>c.kind==='holder');if(holders.length){const result=await verifyCleanupHolderCredits({bundle:{...bundle,scope:'production-holder-credit',credits:holders.map(({kind,...credit})=>credit)},connection:reader,verifierFactory,paced:false});total+=BigInt(result.totalLamports);proofs.push(...result.credits);for(const credit of result.credits)entitlements.add(`${credit.cycle}:${credit.index}`);}
 const bonus=bundle.credits.filter(c=>c.kind==='bonus');if(!bonus.length)return{totalLamports:String(total),credits:proofs};
 assert(plain(bundle.ledger.dailyBonusSnapshots));const selection=dailyPaymentCandidates(bundle.ledger);assert.equal(selection.unavailable,0,'Daily Bonus assignments failed canonical snapshot verification.');
 const verifier=verifierFactory({connection:reader,programId:bundle.programId,authority:AUTHORITY,approvedHash:bundle.approvedHash});
 for(const credit of bonus){
  assert(typeof credit.mint==='string'&&typeof credit.snapshotId==='string'&&typeof credit.source==='string');
  const candidates=selection.candidates.filter(c=>c.snapshot.day===credit.snapshotId&&c.source.collectionSignature===credit.source&&c.source.mint===credit.mint&&c.recipient===bundle.wallet&&c.payment.signature===credit.signature);assert.equal(candidates.length,1,'Daily Bonus credit has no unique production assignment.');
  const candidate=candidates[0],{snapshot,payout,manifest,leaf,payment}=candidate;assert.equal(leaf.amount,credit.amountLamports);assert.equal(payment.amountReceived,credit.amountLamports);assert.equal(payment.bitmap,true);assert.equal(payout.receiptMode,'bitmap');
  const addresses=rewardAddresses({programId:bundle.programId,authority:AUTHORITY,mint:credit.mint,cycleId:manifest.cycleId});assert.equal(String(addresses.cycle),credit.cycle);assert.equal(payment.payment,credit.cycle);assert.equal(payout.cycle,credit.cycle);
  const entitlement=`${credit.cycle}:${leaf.index}`;assert(!entitlements.has(entitlement),'Duplicate incoming reward entitlement.');entitlements.add(entitlement);
  const verified=await verifier.verifyAutomaticPayout({mint:credit.mint,recipient:bundle.wallet,signature:credit.signature,kind:'bonus',snapshotId:credit.snapshotId,source:credit.source,receiptId:credit.cycle},{state:bundle.state,rewardState:bundle.ledger});
  assert(verified.mint===credit.mint&&verified.recipient===bundle.wallet&&verified.payoutKind==='bonus'&&verified.receiptId===credit.cycle&&verified.amountLamports===credit.amountLamports&&verified.netLamports===credit.amountLamports);
  assert(verified.proofs?.length===1&&verified.proofs[0].signature===credit.signature&&verified.proofs[0].slot===credit.slot&&verified.proofs[0].verified===true&&verified.proofs[0].cluster==='devnet'&&verified.proofs[0].commitment==='finalized');
  const tx=await reader.getTransaction(credit.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await reader.getSignatureStatuses([credit.signature],{searchTransactionHistory:true})).value?.[0];
  assert(tx?.meta?.err===null&&status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===tx.slot&&tx.slot===credit.slot&&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>0&&tx.blockTime>=(payout.payoutAt??snapshot.end));assert.deepEqual(tx.transaction.signatures,[credit.signature]);
  const message=tx.transaction.message,staticKeys=message.accountKeys||message.staticAccountKeys,keys=[...staticKeys,...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])];assert.equal(new Set(keys.map(String)).size,keys.length);
  assert(message.header.numRequiredSignatures===1&&String(staticKeys[0])===AUTHORITY&&nacl.sign.detached.verify(message.serialize(),bs58.decode(credit.signature),staticKeys[0].toBytes()));
  assert(tx.meta.preBalances?.length===keys.length&&tx.meta.postBalances?.length===keys.length);tx.meta.preBalances.forEach(safe);tx.meta.postBalances.forEach(safe);assert(safe(tx.meta.fee)>0n);
  const expected=new Map(keys.map(key=>[String(key),0n])),add=(key,n)=>{assert(expected.has(String(key)));expected.set(String(key),expected.get(String(key))+n);};add(AUTHORITY,-safe(tx.meta.fee));let instructions=0;
  for(const ix of message.instructions||message.compiledInstructions){if(keys[ix.programIdIndex].equals(ComputeBudgetProgram.programId))continue;assert.equal(String(keys[ix.programIdIndex]),bundle.programId);
   const data=Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data),accounts=Array.from(ix.accounts||ix.accountKeyIndexes,i=>String(keys[i]));assert(data.subarray(0,8).equals(rewardDiscriminator('global','payout_bitmap_sol'))&&accounts[3]===credit.cycle);
   const paid=manifest.leaves.find(l=>l.index===data.readUInt32LE(16)&&l.recipient===accounts[4]);assert(paid&&String(data.readBigUInt64LE(8))===paid.amount);add(addresses.vault,-amount(paid.amount));add(paid.recipient,amount(paid.amount));instructions++;
  }
  assert(instructions>0);keys.forEach((key,index)=>assert.equal(safe(tx.meta.postBalances[index])-safe(tx.meta.preBalances[index]),expected.get(String(key)),'Reward transaction contains an unexplained native movement.'));
  const proof=rewardPayoutProof(tx,{program:new PublicKey(bundle.programId),cycle:addresses.cycle,vault:addresses.vault,manifest,leaf,bitmap:true});assert(proof?.finalized&&proof.balanceDeltaVerified&&proof.signature===credit.signature&&proof.amount===credit.amountLamports);
  const account=await reader.getAccountInfo(addresses.cycle,'finalized'),cycle=parseCycleFields(account);assert(account?.owner.equals(new PublicKey(bundle.programId))&&cycle?.bitmap&&bitmapPaid(cycle.bitmap,leaf.index));
  for(const[name,value]of Object.entries({vault:String(addresses.vault),cycleId:manifest.cycleId,root:manifest.root,asset:'SOL',totalAmount:manifest.totalAmount,leafCount:manifest.leaves.length,cutoffAt:snapshot.end,payoutAt:payout.payoutAt??snapshot.end}))assert.equal(cycle[name],value);
  assert(amount(cycle.distributedAmount)>=amount(leaf.amount)&&amount(cycle.distributedAmount)<=amount(manifest.totalAmount));const vi=keys.findIndex(k=>k.equals(addresses.vault));assert(vi>=0);
  proofs.push({kind:'bonus',mint:credit.mint,snapshotId:credit.snapshotId,source:credit.source,signature:credit.signature,slot:credit.slot,amountLamports:credit.amountLamports,cycle:credit.cycle,index:leaf.index,vaultDebitLamports:String(safe(tx.meta.preBalances[vi])-safe(tx.meta.postBalances[vi]))});total+=amount(credit.amountLamports);
 }
 return{totalLamports:String(total),credits:proofs};
}
