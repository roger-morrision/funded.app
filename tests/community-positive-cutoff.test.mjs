import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {join} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {buildCommunityManifest} from '../community-merkle.js';
import {communityArchiveFixture} from './readiness/community-archive-fixture.mjs';
import {captureExactCommunitySnapshot} from '../server/community-snapshot.mjs';
import {verifyCommunitySnapshotArchive} from '../server/community-snapshot-archive.mjs';
import {verifyIndependentCommunityCutoff} from '../scripts/devnet-e2e/community-positive-proof.mjs';
async function archives(t){
 const f=await communityArchiveFixture(t),record=await f.service().prepare(f.input),server=JSON.parse(await readFile(join(f.directory,record.snapshotEvidence.sha256+'.json'),'utf8'));
 const infos=f.tokenInfos.map((info,i)=>{const data=Buffer.from(info.data);data.writeBigUInt64LE([70n,30n][i],64);return {...info,data};});
 const balances=amounts=>amounts.map((amount,i)=>({accountIndex:i,mint:String(f.eligibility),owner:new PublicKey(f.tokenInfos[i].data.subarray(32,64)).toBase58(),uiTokenAmount:{amount:String(amount)}}));
 const blocks=new Map(f.blocks);blocks.set(1003,{parentSlot:1002,transactions:[{transaction:{message:{accountKeys:f.addresses}},meta:{err:null,preTokenBalances:balances([60,40]),postTokenBalances:balances([70,30])}}]});
 const connection={...f.connection,getSlot:async()=>1003,getTokenLargestAccounts:async()=>({context:{slot:1003},value:f.addresses.map(address=>({address}))}),
  getMultipleAccountsInfoAndContext:async()=>({context:{slot:1003},value:[f.mintInfo,...infos]}),getBlocks:async()=>[1001,1002,1003],getParsedBlock:async slot=>blocks.get(slot),
  getSignatureStatuses:async()=>({context:{slot:1003},value:[{slot:1000,err:null,confirmationStatus:'finalized',confirmations:null}]})};
 let pointer;const snapshot=await captureExactCommunitySnapshot({connection,mint:f.eligibility,launchMint:f.launch,migrationSignature:f.migrationSignature,
  onEvidence:async(evidence,snapshot)=>{pointer=await f.archive.save({context:server.context,evidence,snapshot});}});
 const independent=JSON.parse(await readFile(join(f.directory,pointer.sha256+'.json'),'utf8'));
 return {f,record,server,independent,snapshot};
}
test('two complete raw banks with different replay provenance authenticate the same original eligibility cutoff',async t=>{
 const {record,server,independent}=await archives(t);verifyCommunitySnapshotArchive(server);verifyCommunitySnapshotArchive(independent);
 assert.equal(server.snapshot.baseSlot,1002);assert.equal(independent.snapshot.baseSlot,1003);assert.equal(server.snapshot.replayedBlocks,2);assert.equal(independent.snapshot.replayedBlocks,3);
 assert.notDeepEqual(server.snapshot,independent.snapshot);
 const result=verifyIndependentCommunityCutoff({independentArchive:independent,context:server.context,recordSnapshot:record.snapshot});
 assert.equal(result.baseSlot,1003);assert.equal(result.replayedBlocks,3);assert.deepEqual(result.accounts,record.snapshot.accounts);
 const rebuilt=buildCommunityManifest({drop:record.manifest.drop,launchMint:record.mint,eligibilityMint:record.eligibilityMint,migrationSignature:record.migrationSignature,
  migrationSlot:result.slot,migrationBlockTime:result.blockTime,snapshot:result,amountBaseUnits:record.reservedBaseUnits,excludedWallets:record.manifest.excludedWallets});
 assert.equal(rebuilt.root,record.manifest.root);assert.equal(rebuilt.snapshotHash,record.manifest.snapshotHash);assert.deepEqual(rebuilt.leaves,record.manifest.leaves);
 assert.equal(record.snapshot.baseSlot,1002);assert.equal(record.snapshot.replayedBlocks,2);
});
test('different original cutoff, balances, supply, coverage or finality never pass as equivalent provenance',async t=>{
 const {record,server,independent}=await archives(t);
 for(const change of [s=>{s.slot++;},s=>{s.blockTime++;},s=>{s.accounts[0].balance=String(BigInt(s.accounts[0].balance)+1n);},
  s=>{s.accounts[0].balance=String(BigInt(s.accounts[0].balance)+1n);s.accounts[1].balance=String(BigInt(s.accounts[1].balance)-1n);},s=>{s.supplyBaseUnits='101';},
  s=>{s.finalized=false;},s=>{s.coverage='current';},s=>{s.source='current-balances';},s=>{s.mint=String(record.mint);}]){
  const snapshot=structuredClone(record.snapshot);change(snapshot);assert.throws(()=>verifyIndependentCommunityCutoff({independentArchive:independent,context:server.context,recordSnapshot:snapshot}));
 }
 const damaged=structuredClone(independent);damaged.snapshot.accounts[0].balance='1';assert.throws(()=>verifyIndependentCommunityCutoff({independentArchive:damaged,context:server.context,recordSnapshot:record.snapshot}));
 const context={...server.context,migrationSignature:'wrong'};assert.throws(()=>verifyIndependentCommunityCutoff({independentArchive:independent,context,recordSnapshot:record.snapshot}));
});
