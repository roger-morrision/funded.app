import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,SystemProgram,ComputeBudgetProgram,ComputeBudgetInstruction,TransactionInstruction,AddressLookupTableAccount,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {buildPumpLaunchPlan,WALLET_NETWORK_FEE_HEADROOM} from '../../mint-router-launch.js';
import {decodeAtomicLaunchInstruction} from '../../atomic-launch.js';
import {executeLaunchPlan} from '../../launch-executor.js';

function fixture(){
 const signer=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
 const payer=signer(71),mint=signer(72),authority=signer(73).publicKey,program=signer(74).publicKey;
 const initializeInstruction=buildAgencyMintV3InitializeInstruction({programId:program,mint:mint.publicKey,creator:payer.publicKey,authority,
 shares:{creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0},selectedAgents:newLaunchAgencySelection(),configRevision:'1'}).instruction;
 const create=new TransactionInstruction({programId:PUMP_PROGRAM_ID,keys:[{pubkey:mint.publicKey,isSigner:true,isWritable:true},{pubkey:payer.publicKey,isSigner:true,isWritable:true}],data:Buffer.from('d6904cec5f8b31b4','hex')});
 const transfer=SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:authority,lamports:1});
 const lookupTable=new AddressLookupTableAccount({key:signer(75).publicKey,state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:initializeInstruction.keys.filter(row=>!row.isSigner).map(row=>row.pubkey)}});
 const options={payer:payer.publicKey,mint,blockhash:String(signer(76).publicKey),launchInstructions:[create],reserveInstructions:[transfer],mintRouterInstruction:initializeInstruction,lookupTable,walletFeeHeadroom:WALLET_NETWORK_FEE_HEADROOM,atomicLaunchIntentHash:'a'.repeat(64)};
 return{payer,mint,options};
}

test('atomic planner produces one exact wrapper and one wallet approval with no message request',async()=>{
 const {payer,mint,options}=fixture(),plan=buildPumpLaunchPlan(options);
 assert.equal(plan.steps.length,1);assert.equal(plan.mintRouterSeparate,false);assert(plan.steps[0].bytes<=1176);
 const instructions=TransactionMessage.decompile(plan.steps[0].transaction.message,{addressLookupTableAccounts:[options.lookupTable]}).instructions;
 assert.equal(instructions.length,2);assert.equal(ComputeBudgetInstruction.decodeSetComputeUnitLimit(instructions[0]).units,1_400_000);const decoded=decodeAtomicLaunchInstruction(instructions[1]);
 assert.equal(decoded.intentHash,options.atomicLaunchIntentHash);assert.equal(decoded.instructions.length,2);
 let approvals=0,messages=0,broadcasts=0;
 const provider={signMessage(){messages++;throw Error('Unexpected wallet message');},async signTransaction(transaction){
  approvals++;const reviewed=TransactionMessage.decompile(transaction.message,{addressLookupTableAccounts:[options.lookupTable]});
  reviewed.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}));
  const signed=new VersionedTransaction(reviewed.compileToV0Message([options.lookupTable]));signed.sign([payer]);return signed;
 }};
 const connection={getLatestBlockhash:async()=>({blockhash:options.blockhash,lastValidBlockHeight:100}),simulateTransaction:async()=>({value:{err:null}}),sendRawTransaction:async raw=>{broadcasts++;const tx=VersionedTransaction.deserialize(raw);return bs58.encode(tx.signatures[0]);},confirmTransaction:async()=>({value:{err:null}})};
 const result=await executeLaunchPlan({connection,provider,payer:payer.publicKey,mint,plan});
 assert(result.signature);assert.equal(approvals,1);assert.equal(messages,0);assert.equal(broadcasts,1);
});

test('oversized atomic payload fails without splitting into additional wallet requests',()=>{
 const {options}=fixture();options.launchInstructions[0].data=Buffer.concat([options.launchInstructions[0].data,Buffer.alloc(1400,7)]);
 assert.throws(()=>buildPumpLaunchPlan(options),/Single-approval launch.*wallet budget|data.*limit|data.*large/i);
});

test('atomic planner requires both verified initialization and active lookup table',()=>{
 const {options}=fixture();
 assert.throws(()=>buildPumpLaunchPlan({...options,mintRouterInstruction:null}),/Verified atomic launch/);
 assert.throws(()=>buildPumpLaunchPlan({...options,lookupTable:null}),/Verified atomic launch/);
});
