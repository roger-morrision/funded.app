// Read-only capture/verification commands. This entry point contains no signer,
// funding, launch, migration, synthetic snapshot or automatic cleanup operation.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {Connection,PublicKey} from '@solana/web3.js';
import {captureExactCommunitySnapshot} from '../../server/community-snapshot.mjs';
import {createCommunitySnapshotArchive} from '../../server/community-snapshot-archive.mjs';
import {buildCommunityManifest} from '../../community-merkle.js';
import {communityAddresses} from '../../server/community-claim-chain.mjs';
import {rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {verifyPositiveCommunityDrop} from './community-positive-proof.mjs';
import {DEVNET_GENESIS_HASH,PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
const MINT='BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB';
const AUTHORITY='7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y';
const ELIGIBILITY='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
const CREATOR='8ZCtLWxvBGwniEgybr1k89wS9NSaKrgxF4kPDvGvn1Wk';
const FUNDING='4HmiQWjq5h897R6Jxkz1s73UcKbeWvP5M17wBHXavgXVxoKMBuorHG76fZz9GkKmirfFAVsP3KAMKS9A3P8zeAxK';
const restore=value=>Array.isArray(value)?value.map(restore):value&&typeof value==='object'
 ?Object.keys(value).length===1&&typeof value.$bytes==='string'?Buffer.from(value.$bytes,'base64'):Object.fromEntries(Object.entries(value).map(([k,v])=>[k,restore(v)])):value;
const json=async file=>JSON.parse(await readFile(file,'utf8'));
try{
 const [mode,input,output]=process.argv.slice(2);assert(['capture','verify'].includes(mode)&&input&&output,
  'Usage: node scripts/devnet-e2e/community-positive-acceptance.mjs capture <original-migration-signature> <archive-directory> | verify <server-export-bundle.json> <public-report.json>');
 const connection=new Connection((await readFile('.secrets/onchain-current-policy-rpc-url','utf8')).trim(),{commitment:'finalized',disableRetryOnRateLimit:true});
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
 if(mode==='capture'){
  const directory=resolve(output),archive=createCommunitySnapshotArchive({directory});let pointer,context;
  const snapshot=await captureExactCommunitySnapshot({connection,mint:new PublicKey(ELIGIBILITY),launchMint:new PublicKey(MINT),migrationSignature:input,
   onEvidence:async(evidence,snapshot)=>{
    const {drop}=communityAddresses({programId:PROGRAM_ID,authority:AUTHORITY,mint:MINT}),{vault}=rewardAddresses({programId:PROGRAM_ID,authority:AUTHORITY,mint:MINT});
    const manifest=buildCommunityManifest({drop:String(drop),launchMint:MINT,eligibilityMint:ELIGIBILITY,migrationSignature:input,migrationSlot:snapshot.slot,
     migrationBlockTime:snapshot.blockTime,snapshot,amountBaseUnits:'30000000000000',excludedWallets:[AUTHORITY,String(vault),String(drop)]});
    context={cluster:'devnet',genesisHash:DEVNET_GENESIS_HASH,commitment:'finalized',programId:PROGRAM_ID,authority:AUTHORITY,launchMint:MINT,
     eligibilityMint:ELIGIBILITY,migrationSignature:input,creator:CREATOR,fundingSignature:FUNDING,snapshotBasis:'pump-migration',automaticDeliveryVersion:2,
     expectedProgramDataSha256:PROGRAM_DATA_SHA256,reservedBaseUnits:'30000000000000',manifestRoot:manifest.root,snapshotHash:manifest.snapshotHash,
     claimWindowSeconds:30*86400,expiresAt:snapshot.blockTime+30*86400};
    pointer=await archive.save({context,evidence,snapshot});
   }});
  assert(pointer,'Original complete raw-bank archive was not captured.');
  await mkdir(directory,{recursive:true});await writeFile(join(directory,'capture.json'),JSON.stringify({readOnly:true,mint:MINT,context,pointer,snapshot},null,2));
  console.log(JSON.stringify({readOnly:true,mint:MINT,migrationSignature:input,migrationSlot:snapshot.slot,archiveSha256:pointer.sha256,archiveBytes:pointer.bytes}));
 }else{
  // Bundle is a read-only export from the deployed selected-mint record and
  // executions; the independent archive path comes from the capture above.
  const bundle=await json(input);assert.equal(bundle.record?.mint,MINT);assert.equal(bundle.expectedProgramId,PROGRAM_ID);assert.equal(bundle.expectedHash,PROGRAM_DATA_SHA256);
  const independentArchive=restore(await json(bundle.independentArchivePath));
  const result=await verifyPositiveCommunityDrop({...bundle,independentArchive,connection});
  assert(bundle.deployedRevision&&/^[a-f0-9]{40}$/.test(bundle.deployedRevision));
  await writeFile(output,JSON.stringify({...result,deployedRevision:bundle.deployedRevision,readOnly:true,checkedAt:new Date().toISOString()},null,2));
  console.log(JSON.stringify({mint:MINT,recipientCount:result.recipientCount,paymentCount:result.paymentCount,claimedBaseUnits:result.claimedBaseUnits,report:output}));
 }
}catch(error){console.error(String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]'));process.exitCode=1;}
