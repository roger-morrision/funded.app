import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,TransactionInstruction,AddressLookupTableAccount} from '@solana/web3.js';
import * as launch from '../../mint-router-launch.js';
const payer=Keypair.fromSeed(new Uint8Array(32).fill(31)).publicKey;
const mint=Keypair.fromSeed(new Uint8Array(32).fill(32));
const instruction=(size=600)=>new TransactionInstruction({programId:Keypair.fromSeed(new Uint8Array(32).fill(33)).publicKey,
 keys:[{pubkey:payer,isSigner:true,isWritable:true},{pubkey:mint.publicKey,isSigner:true,isWritable:true}],data:Buffer.alloc(size)});
test('split coin creation provides separate accurate reviews for both wallet approvals',()=>{
 const plan=launch.buildPumpLaunchPlan({payer,mint,blockhash:payer.toBase58(),mintRouterInstruction:instruction(),launchInstructions:[instruction()]});
 assert.equal(plan.steps.length,2);assert.equal(plan.steps[0].kind,'initialize-mint-router');
 assert.equal(typeof launch.attachLaunchStepReviews,'function','all creation steps need a mobile review');
 const summary={kind:'launch',tokenSymbol:'TEST',mint:mint.publicKey.toBase58(),reserveTokens:'30000000'};
 launch.attachLaunchStepReviews(plan,summary);
 for(const step of plan.steps)assert.deepEqual(step.transaction.fundedLaunchSummary,{...summary,stepKind:step.kind});
 assert.notEqual(plan.steps[0].transaction.fundedLaunchSummary,plan.steps[1].transaction.fundedLaunchSummary);
 assert.equal(summary.stepKind,undefined);
});
for(const v0 of [false,true])test(`${v0?'v0':'legacy'} launch splits before approval to leave room for wallet network fees`,()=>{
 const address=Keypair.fromSeed(new Uint8Array(32).fill(34)).publicKey;
 const lookupTable=new AddressLookupTableAccount({key:address,state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:[address]}});
 const reserveInstructions=v0?[new TransactionInstruction({programId:instruction().programId,keys:[{pubkey:address,isSigner:false,isWritable:true}],data:Buffer.alloc(1)})]:[];
 let input,original;
 for(let size=100;size<600;size++){
  input={payer,mint,blockhash:payer.toBase58(),mintRouterInstruction:instruction(),launchInstructions:[instruction(size)],reserveInstructions,lookupTable};
  original=launch.buildPumpLaunchPlan(input);if(original.steps.length===1&&original.steps[0].bytes>1176)break;
 }
 assert.equal(original.steps.length,1);assert(original.steps[0].bytes>1176);
 const plan=launch.buildPumpLaunchPlan({...input,walletFeeHeadroom:56});
 assert.equal(plan.steps.length,2,'wallet priority instructions must fit before a burn or approval');
 assert(plan.steps.every(step=>step.bytes+56<=1232));
});
