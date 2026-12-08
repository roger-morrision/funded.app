import test from'node:test';import assert from'node:assert/strict';import{Keypair,PublicKey,SystemProgram}from'@solana/web3.js';import{TOKEN_PROGRAM_ID}from'@solana/spl-token';
import{buildRewardManifest}from'../reward-merkle.js';import{rewardAddresses,rewardReserveAddress}from'../server/automatic-reward-chain.mjs';import{bitmapCanonicalRows}from'../server/reward-bitmap-attempt.mjs';import{rewardBatchTransaction}from'../server/reward-batch.mjs';
import{readBitmapProbeRecipients,guardBitmapProbeSignature}from'../scripts/devnet-e2e/reward-worker-runtime.mjs';import{BITMAP_PROBE_RECIPIENTS,DEVNET_USDC}from'../scripts/devnet-e2e/reward-worker-acceptance.mjs';
const publicKey=()=>Keypair.generate().publicKey;
function fixture({asset='USDC',missing=true}={}){
 const authority=publicKey(),programId=String(publicKey()),mint=String(publicKey()),quote=new PublicKey(DEVNET_USDC),assetMint=asset==='SOL'?'SOL':DEVNET_USDC;
 const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:assetMint,allocations:BITMAP_PROBE_RECIPIENTS.map(recipient=>({recipient,amount:asset==='SOL'?'500000':'1'}))});
 const {vault,cycle}=rewardAddresses({programId,authority,mint,cycleId:manifest.cycleId}),reserve=rewardReserveAddress({programId,vault,asset:assetMint});
 const plan={id:'reward-worker-crash:fixture',mint,asset:assetMint,kind:'holder',cycle:String(cycle),manifest,cutoffAt:100,payoutAt:101};
 const spec={version:1,cluster:'devnet',runId:'a'.repeat(24),asset,amount:asset==='SOL'?'1000000':'2',authority:String(authority),programId,programDataSha256:'b'.repeat(64),mint,recipient:BITMAP_PROBE_RECIPIENTS[0],recipients:[...BITMAP_PROBE_RECIPIENTS],executionMode:'default-bitmap-batch',usdcMint:DEVNET_USDC,
  recipientPreflight:BITMAP_PROBE_RECIPIENTS.map((recipient,index)=>({recipient,ataExists:!missing||index===0})),maximumAuthorityDebitLamports:asset==='SOL'?'12000000':'20000000',vault:String(vault),cycle:String(cycle),reserve:String(reserve),plan,budget:{rents:[{bytes:165,lamports:1000}],maximumFeePerTransactionLamports:10000}};
 const account=(owner,data)=>({owner,data,lamports:1000,executable:false}),wallet=()=>account(SystemProgram.programId,Buffer.alloc(0));
 const token=(owner,amount)=>{const data=Buffer.alloc(165);quote.toBuffer().copy(data);new PublicKey(owner).toBuffer().copy(data,32);data.writeBigUInt64LE(BigInt(amount),64);data[108]=1;return account(TOKEN_PROGRAM_ID,data);};
 const mintBytes=Buffer.alloc(82);mintBytes[44]=6;mintBytes[45]=1;
 const accounts=[wallet(),wallet(),token(spec.recipients[0],0),missing?null:token(spec.recipients[1],0),token(spec.authority,487),account(TOKEN_PROGRAM_ID,mintBytes)];
 let simulations=0;const balance=3500000000,connection={getMultipleAccountsInfo:async()=>asset==='SOL'?accounts.slice(0,2):accounts,getFeeForMessage:async()=>({value:5000}),getBalance:async()=>balance,
  simulateTransaction:async()=>{simulations++;return{value:{err:null,accounts:[{lamports:balance-5000-(asset==='USDC'&&missing?1000:0)}]}};}};
 const rows=bitmapCanonicalRows({plan,leaves:manifest.leaves,programId,currentAuthority:authority,before:{vault:String(vault),reserve:String(reserve),tokenProgram:String(TOKEN_PROGRAM_ID)}});
 const tx=rewardBatchTransaction(rows,authority,String(publicKey()),10000);
 return{spec,accounts,connection,tx,balance,get simulations(){return simulations;}};
}
test('bounded presign guard accepts exact native and classic USDC batches with existing or one quoted missing ATA',async()=>{
 for(const input of[{asset:'SOL'},{asset:'USDC',missing:false},{asset:'USDC',missing:true}]){
  const x=fixture(input);await guardBitmapProbeSignature(x.connection,x.spec,x.tx.serializeMessage());assert.equal(x.simulations,1);
 }
});
test('recipient/source reread rejects extra unquoted missing ATA, corrupted owner/mint and frozen or unfunded real-USDC source',async()=>{
 for(const mutate of[
  x=>{x.accounts[2]=null;},x=>{x.accounts[2].owner=SystemProgram.programId;},x=>{publicKey().toBuffer().copy(x.accounts[2].data,32);},
  x=>{publicKey().toBuffer().copy(x.accounts[2].data);},x=>{x.accounts[2].data[108]=2;},x=>{x.accounts[4].data.writeBigUInt64LE(1n,64);},
  x=>{x.accounts[5].owner=SystemProgram.programId;},x=>{x.accounts[0].owner=TOKEN_PROGRAM_ID;}]){
  const x=fixture();mutate(x);await assert.rejects(readBitmapProbeRecipients(x.connection,x.spec,{recheck:true}));
 }
});
test('scope, fee, actual ATA debit and protected-reserve simulation failures refuse before a signature',async()=>{
 for(const mutate of[
  x=>{x.tx.instructions[1].keys[2].pubkey=publicKey();},x=>{x.tx.instructions.at(-1).data[8]^=1;},
  x=>{x.connection.getFeeForMessage=async()=>({value:10001});},
  x=>{x.connection.simulateTransaction=async()=>({value:{err:null,accounts:[{lamports:x.balance-11001}]}});},
  x=>{x.connection.getBalance=async()=>3000005000;},x=>{x.connection.simulateTransaction=async()=>({value:{err:{InstructionError:[0,'error']}}});}]){
  const x=fixture();mutate(x);await assert.rejects(guardBitmapProbeSignature(x.connection,x.spec,x.tx.serializeMessage()));
 }
});
