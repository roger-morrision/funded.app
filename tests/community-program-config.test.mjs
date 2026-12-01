import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {CONFIGURED_DEVNET_PROGRAM as release} from '../configured-devnet-program.js';
import {communityProgramForLaunch} from '../server/community-program-config.mjs';
import {communityAddresses,buildCommunityInitializeInstruction} from '../server/community-claim-chain.mjs';
import {buildCommunityManifest} from '../community-merkle.js';

const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
function config({programId=release.programId,hash=release.programDataSha256,cluster='devnet',override}={}){
  const authority=key(1),env={SOLANA_CLUSTER:cluster,FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:hash,
    ...(override===undefined?{}:{FUNDED_V3_COMMUNITY_ACCOUNT_SETUP:override})};
  const launch={onchainVerified:true,cluster,pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:authority}};
  return communityProgramForLaunch(launch,env,()=>({publicKey:new PublicKey(authority)}));
}
test('reviewed configurable Devnet release defaults to app-created community ATA',()=>{
  assert.equal(config().accountSetup,'app');
});
test('explicit community setup overrides the reviewed default and validates input',()=>{
  assert.equal(config({override:'program'}).accountSetup,'program');
  assert.equal(config({override:'app'}).accountSetup,'app');
  assert.throws(()=>config({override:'invalid'}),/Invalid community account setup/);
});
test('other Devnet programs retain program-created community ATA behavior',()=>{
  assert.equal(config({programId:key(2)}).accountSetup,'program');
});
test('a different ProgramData commitment cannot inherit reviewed ATA capability',()=>{
  assert.equal(config({hash:'a'.repeat(64)}).accountSetup,'program');
});
test('the configured Devnet identity remains unavailable on Mainnet',()=>{
  assert.throws(()=>config({cluster:'mainnet-beta'}),/Verified V3 community program/);
});
test('reviewed default places idempotent ATA creation before the community opening',()=>{
  const selected=config(),authority=key(1),mint=key(2),eligibilityMint=key(3),creator=key(4);
  const {drop}=communityAddresses({programId:selected.programId,authority,mint});
  const manifest=buildCommunityManifest({drop:drop.toBase58(),launchMint:mint,eligibilityMint,
    migrationSignature:bs58.encode(new Uint8Array(64).fill(1)),migrationSlot:10,migrationBlockTime:100,
    snapshot:{mint:eligibilityMint,slot:10,blockTime:100,finalized:true,coverage:'finalized-exact-slot-v1',supplyBaseUnits:'1',accounts:[{wallet:creator,balance:'1'}]},amountBaseUnits:'100'});
  const built=buildCommunityInitializeInstruction({programId:selected.programId,authority,creator,mint,eligibilityMint,
    tokenProgram:TOKEN_2022_PROGRAM_ID,manifest,sourceVaultBalance:'100',accountSetup:selected.accountSetup});
  assert.equal(built.instructions.length,2);
  assert.ok(built.instructions[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
  assert.deepEqual(built.instructions[0].data,Buffer.from([1]));
  assert.equal(built.instructions[0].keys[1].pubkey.toBase58(),built.dropToken);
  assert.equal(built.instructions[1],built.instruction);
});
