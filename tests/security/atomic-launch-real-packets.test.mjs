import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey,ComputeBudgetProgram,ComputeBudgetInstruction,TransactionInstruction,AddressLookupTableAccount,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {createBurnCheckedInstruction,getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {buildAtomicLaunchInstruction} from '../../atomic-launch.js';
import {buildPumpLaunchPlan,WALLET_NETWORK_FEE_HEADROOM} from '../../mint-router-launch.js';
const {receipts}=JSON.parse(readFileSync(new URL('../fixtures/atomic-launch-public-receipts.json',import.meta.url)));
const ix=row=>new TransactionInstruction({programId:new PublicKey(row.programId),keys:row.keys.map(k=>({...k,pubkey:new PublicKey(k.pubkey)})),data:Buffer.from(row.dataHex,'hex')});
function rename(instruction,name){
 const data=instruction.data;let offset=8;
 for(let n=0;n<2;n++)offset+=4+data.readUInt32LE(offset);
 const str=value=>{const bytes=Buffer.from(value),length=Buffer.alloc(4);length.writeUInt32LE(bytes.length);return Buffer.concat([length,bytes]);};
 return new TransactionInstruction({...instruction,data:Buffer.concat([data.subarray(0,8),str(name),str('MAXTICKER1'),data.subarray(offset)])});
}
function fixture(receipt,{unicode=false,paired=false,promotion=false}={}){
 const instructions=receipt.instructions.map(ix),table=receipt.lookupTables[0],payer=new PublicKey(receipt.payer);
 const lookupTable=new AddressLookupTableAccount({key:new PublicKey(table.key),state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:[...new Set([...table.addresses,receipt.authority])].map(k=>new PublicKey(k))}});
 const launchInstructions=paired?receipt.offlinePairedSdkInstructions.map(ix):instructions.slice(0,3);
 launchInstructions[0]=rename(launchInstructions[0],(unicode?'界':'A').repeat(32));
 const richMint=new PublicKey('C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64');
 const burnInstruction=promotion?createBurnCheckedInstruction(getAssociatedTokenAddressSync(richMint,payer),richMint,payer,1000000n,6,[],TOKEN_PROGRAM_ID):null;
 return{payer,mint:{publicKey:new PublicKey(receipt.mint)},blockhash:receipt.blockhash,launchInstructions,reserveInstructions:instructions.slice(3),mintRouterInstruction:ix(receipt.initializeInstruction),lookupTable,burnInstruction,walletFeeHeadroom:WALLET_NETWORK_FEE_HEADROOM,atomicLaunchIntentHash:'a'.repeat(64)};
}
function bytes(options){
 const wrapper=buildAtomicLaunchInstruction({initializeInstruction:options.mintRouterInstruction,instructions:[...options.launchInstructions,...options.reserveInstructions,...(options.burnInstruction?[options.burnInstruction]:[])],intentHash:options.atomicLaunchIntentHash});
 const message=new TransactionMessage({payerKey:options.payer,recentBlockhash:options.blockhash,instructions:[wrapper]}).compileToV0Message([options.lookupTable]);
 try{return new VersionedTransaction(message).serialize().length;}
 catch(error){if(/encoding overruns Uint8Array/.test(error.message))return Infinity;throw error;}
}
for(const [index,receipt]of receipts.entries()){
 for(const options of [{},{unicode:true},{promotion:true},{paired:true},{paired:true,promotion:true}]){
  test(`public ${index?'standard':'developer escrow'} receipt packet ${JSON.stringify(options)} includes 56-byte wallet allowance`,t=>{
   const input=fixture(receipt,options),size=bytes(input);t.diagnostic(`encoded bytes: ${size}; wallet budget: 1176`);
   if(size<=1176){
    const plan=buildPumpLaunchPlan(input);assert.equal(plan.steps.length,1);
    const transaction=plan.steps[0].transaction;
    const message=TransactionMessage.decompile(transaction.message,{addressLookupTableAccounts:[input.lookupTable]});
    assert.equal(ComputeBudgetInstruction.decodeSetComputeUnitLimit(message.instructions[0]).units,1_400_000);
    assert.equal(transaction.signatures.length,2,'Creator and mint signature slots are included in packet size.');
    message.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}));
    const walletTransaction=new VersionedTransaction(message.compileToV0Message([input.lookupTable]));
    assert(walletTransaction.serialize().length<=1232,'Explicit compute budget plus Phantom priority price must fit the wire limit.');
    assert.equal(plan.steps[0].bytes,transaction.serialize().length);
   }
   else assert.throws(()=>buildPumpLaunchPlan(input),/Single-approval launch.*wallet budget/);
  });
 }
}
