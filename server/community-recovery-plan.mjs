import{createHash}from'node:crypto';
import{PublicKey}from'@solana/web3.js';
import{verifyCommunityProof}from'../community-merkle.js';
import{communityAddresses}from'./community-claim-chain.mjs';
import{SOLANA_GENESIS}from'../solana-network.js';
const digest=x=>createHash('sha256').update(x).digest('hex');
const discriminator=createHash('sha256').update('account:CommunityPayment').digest().subarray(0,8);
const units=x=>typeof x==='string'&&/^(0|[1-9]\d*)$/.test(x)&&BigInt(x)<=0xffffffffffffffffn;

// Proposal only. Original deadlines, manifests and payment accounts are never
// changed. Any later compensation needs its own reviewed authority and durable
// execution journal; this proposal is not an original community-claim proof.
export function buildCommunityRecoveryPlan({cluster,genesisHash,entries,payments,bankSlot,at}){
 if(cluster!=='devnet'||genesisHash!==SOLANA_GENESIS.devnet)throw Error('Recovery inventory requires verified Devnet.');
 if(!Number.isSafeInteger(bankSlot)||bankSlot<=0||!Number.isSafeInteger(at)||at<=0||!(payments instanceof Map)||!Array.isArray(entries)||!entries.length)throw Error('A complete finalized bank and frozen manifests are required.');
 const seen=new Set(),drops=new Set(),paymentKeys=new Set(),recipients=[],totals=new Map();let paid=0;
 for(const entry of entries){
  const{programId,mint,authority,manifest}=entry;
  if(!Number.isSafeInteger(manifest?.expiresAt)||manifest.expiresAt>=at)throw Error('Original claim window must be expired.');
  const{drop}=communityAddresses({programId,mint,authority});
  if(drops.has(String(drop)))throw Error('Duplicate original recovery drop.');drops.add(String(drop));
  if(manifest.drop!==String(drop)||!Array.isArray(manifest.leaves)||!manifest.leaves.length||!units(manifest.totalAmount)||!units(entry.reservedBaseUnits)
   ||BigInt(manifest.totalAmount)>BigInt(entry.reservedBaseUnits)||!/^[a-f0-9]{64}$/.test(manifest.snapshotHash))throw Error('Frozen recovery manifest is invalid.');
  let sum=0n;const indices=new Set(),wallets=new Set();
  for(const leaf of manifest.leaves){
   if(!units(leaf.amount)||BigInt(leaf.amount)===0n||!Number.isSafeInteger(leaf.index)||leaf.index<0||leaf.index>=manifest.leaves.length
    ||indices.has(leaf.index)||wallets.has(leaf.recipient))throw Error('Original recovery leaves are duplicate or invalid.');
   indices.add(leaf.index);wallets.add(leaf.recipient);sum+=BigInt(leaf.amount);
   if(!verifyCommunityProof({drop:String(drop),recipient:leaf.recipient,amount:leaf.amount,index:leaf.index,proof:leaf.proof,root:manifest.root}))throw Error('Frozen original leaf proof differs.');
   const id=digest(JSON.stringify(['funded-community-recovery-v1',programId,mint,String(drop),manifest.root,manifest.snapshotHash,leaf.index,leaf.recipient,leaf.amount]));
   if(seen.has(id))throw Error('Duplicate original recovery allocation.');seen.add(id);
   const{payment}=communityAddresses({programId,mint,authority,recipient:leaf.recipient});
   if(paymentKeys.has(String(payment)))throw Error('Duplicate canonical original payment.');paymentKeys.add(String(payment));
   if(!payments.has(String(payment)))throw Error('Missing finalized payment bank coverage.');
   const account=payments.get(String(payment));
   if(account){
    const bytes=Buffer.from(account.data);
    if(String(account.owner)!==String(programId)||bytes.length!==92||!bytes.subarray(0,8).equals(discriminator)
     ||!bytes.subarray(8,40).equals(drop.toBuffer())||!bytes.subarray(40,72).equals(new PublicKey(leaf.recipient).toBuffer())
     ||String(bytes.readBigUInt64LE(72))!==leaf.amount||bytes.readUInt32LE(80)!==leaf.index)throw Error('Canonical original payment account differs.');
    paid++;continue;
   }
   recipients.push({id,mint,originalDrop:String(drop),originalRoot:manifest.root,originalSnapshotHash:manifest.snapshotHash,originalExpiresAt:manifest.expiresAt,
    originalIndex:leaf.index,recipient:leaf.recipient,amountBaseUnits:leaf.amount,payment:String(payment)});
   totals.set(mint,(totals.get(mint)||0n)+BigInt(leaf.amount));
  }
  if(sum>BigInt(manifest.totalAmount))throw Error('Recovery leaves exceed original reserve.');
 }
 recipients.sort((a,b)=>a.id.localeCompare(b.id));
 const planHash=digest(JSON.stringify(recipients));
 return{schemaVersion:1,status:recipients.length?'requires-separate-compensation':'no-missing-allocations',cluster,genesisHash,bankSlot,checkedAt:new Date(at*1000).toISOString(),
  scope:'frozen-original-expired-allocations-minus-canonical-paid-leaves',planHash,originalPaidAllocations:paid,missingAllocations:recipients.length,
  totalsByMint:[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([mint,amount])=>({mint,amountBaseUnits:String(amount)})),recipients,
  transactionsSigned:0,transactionsSubmitted:0,originalDeadlinesPreserved:true};
}
