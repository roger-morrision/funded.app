// Read-only: prepare an exact separate-compensation inventory, never a claim.
import{readFileSync,writeFileSync}from'node:fs';
import{Connection,PublicKey}from'@solana/web3.js';
import{communityAddresses}from'../server/community-claim-chain.mjs';
import{buildCommunityRecoveryPlan}from'../server/community-recovery-plan.mjs';
import{readProgramDataEvidence,DEVNET_GENESIS_HASH}from'../server/automatic-reward-chain.mjs';
import{buildCommunityManifest}from'../community-merkle.js';
import{isDeepStrictEqual}from'node:util';
import{deriveAgencyPolicyV3}from'../agency-mint-router-v3.js';
import{decodeAgencyRules}from'../agency-rules-v3.js';
import{verifyPumpMigrationTransaction}from'../server/community-snapshot.mjs';
const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);if(i<0||!args[i+1])throw Error('Missing '+name);return args[i+1];};
try{
 const input=JSON.parse(readFileSync(option('--input'),'utf8'));
 const output=option('--output'),rpc=readFileSync(option('--rpc-file'),'utf8').trim(),hash=option('--expected-program-hash');
 if(!/^[a-f0-9]{64}$/.test(hash)||input.cluster!=='devnet'||!Array.isArray(input.entries)||!input.entries.length)throw Error('Verified Devnet manifests and reviewed hash required.');
 const connection=new Connection(rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(25000)})});
 const genesisHash=await connection.getGenesisHash();if(genesisHash!==DEVNET_GENESIS_HASH)throw Error('Wrong RPC network.');
 for(const programId of new Set(input.entries.map(x=>x.programId))){const p=await readProgramDataEvidence(connection,new PublicKey(programId));if(p.sha256!==hash)throw Error('Deployed program differs from reviewed bytes.');}
 // Rebuild every root from the saved original exact-slot snapshot. A set of
 // self-consistent caller-created Merkle leaves alone is not an archive anchor.
 const unanchoredDropMints=[];
 for(const entry of input.entries){const m=entry.manifest;
  const rebuilt=buildCommunityManifest({drop:m.drop,launchMint:entry.mint,eligibilityMint:m.eligibilityMint,migrationSignature:m.migrationSignature,
   migrationSlot:m.migrationSlot,migrationBlockTime:m.migrationBlockTime,snapshot:entry.snapshot,amountBaseUnits:entry.reservedBaseUnits,excludedWallets:m.excludedWallets});
  const{expiresAt,claimWindowSeconds,...saved}=m;
  if(!isDeepStrictEqual(rebuilt,saved))throw Error('Complete original archived manifest differs from recovery manifest.');
  if(!Number.isSafeInteger(claimWindowSeconds)||claimWindowSeconds<=0||expiresAt!==m.migrationBlockTime+claimWindowSeconds)throw Error('Original captured deadline differs from migration policy.');
  const {drop}=communityAddresses(entry),account=await connection.getAccountInfo(drop,'finalized');
  if(account){const b=Buffer.from(account.data);if(String(account.owner)!==entry.programId||b.length<350||b.subarray(168,200).toString('hex')!==m.root
   ||b.subarray(200,232).toString('hex')!==m.snapshotHash||String(b.readBigUInt64LE(312))!==m.totalAmount||Number(b.readBigInt64LE(336))!==m.expiresAt)throw Error('Finalized original drop differs from archived manifest.');}
  else{
   const policy=await connection.getAccountInfo(deriveAgencyPolicyV3(entry.programId,entry.mint).address,'finalized'),bytes=Buffer.from(policy?.data||[]);
   if(String(policy?.owner)!==entry.programId||![423,663].includes(bytes.length)||new PublicKey(bytes.subarray(8,40)).toBase58()!==entry.mint
    ||new PublicKey(bytes.subarray(72,104)).toBase58()!==entry.authority||decodeAgencyRules(bytes,bytes.length===663?623:383).communityWindowSeconds!==claimWindowSeconds)throw Error('Unopened original policy window is not independently verified.');
   const tx=await connection.getTransaction(m.migrationSignature,{commitment:'finalized',maxSupportedTransactionVersion:0});
   const migration=verifyPumpMigrationTransaction({transaction:tx,launchMint:entry.mint});
   if(migration.slot!==m.migrationSlot||migration.blockTime!==m.migrationBlockTime)throw Error('Original migration cutoff differs.');
   // These old Devnet records predate the raw archive requirement. Keep their
   // saved exact-slot proposal visible, but never label it execution-authorized.
   unanchoredDropMints.push(entry.mint);
  }
 }
 // Establish expiry before taking the first payment bank, so no later original
 // payment can invalidate an earlier null while subsequent batches are read.
 const expiryFloor=await connection.getSlot('finalized'),expiryTime=await connection.getBlockTime(expiryFloor);
 if(!Number.isSafeInteger(expiryTime)||input.entries.some(x=>!Number.isSafeInteger(x.manifest?.expiresAt)||x.manifest.expiresAt>=expiryTime))throw Error('Every original window must already be expired at the finalized bank floor.');
 const keys=input.entries.flatMap(x=>x.manifest.leaves.map(l=>communityAddresses({programId:x.programId,mint:x.mint,authority:x.authority,recipient:l.recipient}).payment));
 const payments=new Map();let bankSlot=expiryFloor;
 for(let i=0;i<keys.length;i+=100){const bank=await connection.getMultipleAccountsInfoAndContext(keys.slice(i,i+100),{commitment:'finalized',minContextSlot:expiryFloor});
  if(bank.value.length!==keys.slice(i,i+100).length||bank.context.slot<bankSlot)throw Error('Finalized payment bank coverage is incomplete.');bankSlot=bank.context.slot;
  bank.value.forEach((value,j)=>payments.set(String(keys[i+j]),value));}
 // No legitimate original claim can land now: all saved windows have expired.
 const clock=await connection.getBlockTime(bankSlot);if(!Number.isSafeInteger(clock))throw Error('Finalized bank time unavailable.');
 const plan=buildCommunityRecoveryPlan({cluster:'devnet',genesisHash,entries:input.entries,payments,bankSlot,at:clock});
 writeFileSync(output,JSON.stringify({...plan,programDataSha256:hash,sourceScope:input.scope,executionAuthorized:false,unanchoredDropMints,
  archiveLimit:unanchoredDropMints.length?'Unopened historical Devnet manifests have no committed on-chain root or durable raw archive pointer; separate original-evidence review is required.':null},null,2));
 console.log(JSON.stringify({output,missingAllocations:plan.missingAllocations,planHash:plan.planHash,transactionsSigned:0,transactionsSubmitted:0}));
}catch(error){console.error(JSON.stringify({errorType:error.name,message:'Recovery preflight failed; no signing or submission performed.'}));process.exitCode=1;}
