// Signed synthetic RPC transactions with actual disposable PG/FILE ownership.
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {getPumpProgram,creatorVaultPda} from '@pump-fun/pump-sdk';
import bs58 from 'bs58';
import {generationSourceFixture} from './devnet-generation-source-fixture.mjs';
import {launchPreparationRequest,addManagedLaunchEvent} from './devnet-generation-launch-event.mjs';
import {deriveMintRouterV3,deriveMintPolicyV3,deriveMintClaimV3,protocolGrossUnits} from '../../mint-router-v3.js';
import {buildV3PolicySettlement} from '../../server/v3-policy-builders.mjs';
import {verifyV3PumpCollection} from '../../server/v3-collection-proof.mjs';
import {loadFinalizedV3Settlement} from '../../server/v3-settlement-proof.mjs';
import {v3AllocationPlan} from '../../server/v3-allocation-plan.mjs';
export async function custodyV3FundingFixture(t,{pendingSettlement=false,settlementAuthorityFile}={}){
 const f=await generationSourceFixture(t,{autoSettlement:pendingSettlement,settlementAuthorityFile}),input=await launchPreparationRequest(f);await f.generation.prepareLaunch(input.request);
 const event=await addManagedLaunchEvent(f,input),creation=await f.generation.verifyNativeCreation({mint:input.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'});
 const record={...event.record,onchainVerified:true};await f.generation.verifyRegistrationPolicy({creation:creation.creation,record});
 await f.store.update(async state=>{state.launches[record.mint]=record;await f.generation.bindRegisteredSource(state,{creation:creation.creation,record,kind:'protected-v3-launch'});});
 const mint=input.mint.publicKey,program=new PublicKey(f.policy.generation.deployment.programId),authority=Keypair.fromSeed(new Uint8Array(32).fill(12)),keeper=Keypair.fromSeed(new Uint8Array(32).fill(13)),router=deriveMintRouterV3(program,mint),policy=deriveMintPolicyV3(program,mint),gross=1000000000n;
 const collectedSlot=f.clock.slot+10,settledSlot=collectedSlot+1;f.clock.slot=settledSlot+100;
 f.connection.getAccountInfoAndContext=async key=>({context:{slot:f.clock.slot},value:f.accounts.get(String(key))||null});
 f.connection.getSignatureStatuses=async signatures=>({context:{slot:f.clock.slot},value:signatures.map(signature=>{const tx=f.transactions.get(signature);return tx?{confirmationStatus:'finalized',err:tx.meta.err,slot:tx.slot}:null;})});
 function native(instructions,signers,slot,routerDelta){
  const tx=new Transaction({feePayer:signers[0].publicKey,recentBlockhash:bs58.encode(createHash('sha256').update(String(slot)).digest())}).add(...instructions);tx.sign(...signers);
  const message=tx.compileMessage(),preBalances=message.accountKeys.map(()=>100000000000),postBalances=[...preBalances],index=message.accountKeys.findIndex(k=>k.equals(router.address));postBalances[index]+=Number(routerDelta);
  const signature=bs58.encode(tx.signature),transaction={slot,blockTime:1800000000,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:5000*signers.length,preBalances,postBalances,loadedAddresses:{writable:[],readonly:[]}}};f.transactions.set(signature,transaction);return{signature,transaction};
 }
 const collectIx=await getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router.address,quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,creatorVault:creatorVaultPda(router.address)}).instruction();
 const collected=native([collectIx],[keeper],collectedSlot,gross),proof=await verifyV3PumpCollection({transaction:collected.transaction,signature:collected.signature,programId:program,mint,expectedLamports:gross});if(!proof)throw Error('Fixture native collection invalid');
 if(pendingSettlement){
  await f.store.update(state=>{state.collections[collected.signature]={mint:String(mint),signature:collected.signature,cluster:'devnet',scope:'per-mint-v3',programId:String(program),router:String(router.address),claimId:proof.claimId.toString('hex'),collectedLamports:Number(gross),status:'collected',onchainVerified:true,attribution:'mint-verified',slot:collectedSlot};});
  return{...f,mint:String(mint),record,collected,proof,authority,router,policyAddress:policy.address};
 }
 const categories=[800000000n,...protocolGrossUnits(record.pumpFeeRoute.protocolSplit).map(units=>gross*BigInt(units)/10000000n)],policyBytes=Buffer.from(f.accounts.get(String(policy.address)).data);policyBytes.writeBigUInt64LE(gross,128);categories.forEach((amount,n)=>policyBytes.writeBigUInt64LE(amount,136+n*8));f.accounts.set(String(policy.address),{...f.accounts.get(String(policy.address)),data:policyBytes});
 const claim=deriveMintClaimV3(program,mint,proof.claimId),claimBytes=Buffer.alloc(144);createHash('sha256').update('account:MintClaimRecordV3').digest().subarray(0,8).copy(claimBytes);proof.claimId.copy(claimBytes,8);mint.toBuffer().copy(claimBytes,40);claimBytes.writeBigUInt64LE(gross,72);categories.forEach((amount,n)=>claimBytes.writeBigUInt64LE(amount,80+n*8));claimBytes.writeBigInt64LE(1800000000n,136);f.accounts.set(String(claim),{owner:program,executable:false,data:claimBytes,lamports:2000000});
 const settleIx=buildV3PolicySettlement({programId:program,mint,authority:authority.publicKey,creator:input.creator.publicKey,claimId:proof.claimId,expectedLamports:gross,split:record.pumpFeeRoute.protocolSplit,auto:true}).instruction;
 const settled=native([settleIx],[authority],settledSlot,-gross),settlementProof=await loadFinalizedV3Settlement({connection:f.connection,signature:settled.signature,programId:program,mint,authority:authority.publicKey,creator:input.creator.publicKey,claimId:proof.claimId,expectedLamports:gross,split:record.pumpFeeRoute.protocolSplit,includePosition:true});if(!settlementProof)throw Error('Fixture native settlement invalid');
 const allocationPlan=v3AllocationPlan({launch:record,settlement:{...settlementProof,programId:String(program),collectionSignature:collected.signature,settlementSignature:settled.signature}});
 await f.store.update(state=>{state.collections[collected.signature]={mint:String(mint),signature:collected.signature,cluster:'devnet',scope:'per-mint-v3',programId:String(program),router:String(router.address),claimId:proof.claimId.toString('hex'),collectedLamports:String(gross),status:'collected',onchainVerified:true,attribution:'mint-verified'};state.v3Settlements||={};state.v3Settlements[collected.signature]={mint:String(mint),cluster:'devnet',collectionSignature:collected.signature,settlementSignature:settled.signature,status:'finalized',allocationPlan};});
 async function advancePolicy(){
  const laterClaim=createHash('sha256').update('later native settlement').digest(),laterSlot=settledSlot+1,instruction=buildV3PolicySettlement({programId:program,mint,authority:authority.publicKey,creator:input.creator.publicKey,claimId:laterClaim,expectedLamports:gross,split:record.pumpFeeRoute.protocolSplit,auto:true}).instruction;
  const later=native([instruction],[authority],laterSlot,-gross),next=Buffer.from(policyBytes);next.writeBigUInt64LE(gross*2n,128);categories.forEach((amount,n)=>next.writeBigUInt64LE(amount*2n,136+n*8));f.accounts.set(String(policy.address),{...f.accounts.get(String(policy.address)),data:next});
  f.connection.getBlockSignatures=async()=>({signatures:[settled.signature]});f.connection.getSignaturesForAddress=async()=>[later,settled].map(item=>({signature:item.signature,slot:item.transaction.slot,confirmationStatus:'finalized',err:null}));
 }
 return{...f,mint:String(mint),collected,settled,allocationPlan,advancePolicy,options:{store:f.store,generation:f.generation,collectionSignature:collected.signature,kind:'community'}};
}
