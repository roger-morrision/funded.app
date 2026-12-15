// Represents a finalized event from the exact two-signer creator wire. No RPC transport.
import assert from 'node:assert/strict';
import {createStandardLaunchIntake} from '../../server/custody-launch-intake.mjs';
import {PublicKey,Keypair} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {agencyDiscriminator,agencySelectionMask,deriveAgencyPolicyV3} from '../../agency-mint-router-v3.js';
import {deriveMintPolicyV3,directedGrossUnits} from '../../mint-router-v3.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {custodyLaunchBootstrapFixture} from './custody-launch-bootstrap-fixture.mjs';
import {createCustodyLaunchWallet} from '../../server/custody-launch-wallet.mjs';
import {createLaunchSetupProducer} from '../../server/devnet-generation-launch-setup.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {addManagedLaunchEvent} from './devnet-generation-launch-event.mjs';

export async function addStandardAgencyEvent(f){
 const {quote,connection,input,registration,standardAgency:pin}=f;
 for(const account of f.accounts.values())account.lamports??=2000000;
 f.transactions=new Map();
 const event=await addManagedLaunchEvent(f,input,{tokenProgram:TOKEN_2022_PROGRAM_ID,metadataUri:registration.metadataUri,blockTime:Math.floor(Date.parse(quote.createdAt)/1000)+1});
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction,signatures=tx.signatures.map(s=>bs58.encode(s));
 f.transactions.delete(event.signature);event.signature=signatures[0];event.record=f.request.registration;
 event.transaction.transaction={message:tx.message,signatures};
 const meta=event.transaction.meta;
 meta.loadedAddresses=tx.message.resolveAddressTableLookups([f.table]);
 const keys=[...tx.message.staticAccountKeys,...meta.loadedAddresses.writable,...meta.loadedAddresses.readonly].map(String);
 meta.preBalances=keys.map(()=>4000000000);meta.postBalances=[...meta.preBalances];
 meta.postBalances[0]-=100000000;meta.postBalances[keys.indexOf(quote.recipient)]+=Number(quote.amountLamports);meta.fee=10000;
 f.transactions.set(event.signature,event.transaction);
 const program=new PublicKey(registration.pumpFeeRoute.programId),mint=input.mint.publicKey,policy=deriveAgencyPolicyV3(program,mint),data=Buffer.alloc(663);
 f.accounts.delete(String(deriveMintPolicyV3(program,mint).address));
 agencyDiscriminator('MintAgencyPolicyV3').copy(data);mint.toBuffer().copy(data,8);input.creator.publicKey.toBuffer().copy(data,40);
 new PublicKey(registration.pumpFeeRoute.initialAuthority).toBuffer().copy(data,72);
 pin.protocolUnits.forEach((v,i)=>data.writeUInt32LE(v,104+4*i));
 directedGrossUnits(registration.feeDistribution.creatorDirected.shares).forEach((v,i)=>data.writeUInt32LE(v,268+4*i));
 data[304]=agencySelectionMask(pin.selectedAgents);new PublicKey(pin.promotionRecipient).toBuffer().copy(data,342);
 data.writeBigUInt64LE(BigInt(pin.revision),374);data[382]=policy.bump;encodeAgencyRules(pin.rules).copy(data,623);
 f.accounts.set(String(policy.address),{owner:program,data,lamports:4000000,executable:false});
 const context=()=>({slot:f.clock.slot+1});
 connection.getTransaction=async signature=>f.transactions.get(signature)||null;
 connection.getSignatureStatuses=async list=>({context:context(),value:list.map(sig=>{const tx=f.transactions.get(sig);return tx?{confirmationStatus:'finalized',err:tx.meta.err,slot:tx.slot}:null;})});
 connection.getSignatureStatus=async signature=>({context:context(),value:(await connection.getSignatureStatuses([signature])).value[0]});
 connection.getAccountInfo=async address=>f.accounts.get(String(address))||null;
 const token=Buffer.alloc(165);mint.toBuffer().copy(token);f.reserve.vault.toBuffer().copy(token,32);
 token.writeBigUInt64LE(BigInt(f.reserve.amount),64);token[108]=1;
 f.accounts.set(String(f.reserve.destination),{owner:TOKEN_2022_PROGRAM_ID,data:token,executable:false,lamports:2000000});
 meta.preTokenBalances=[];meta.postTokenBalances=[{accountIndex:keys.indexOf(String(f.reserve.destination)),mint:String(mint),owner:String(f.reserve.vault),uiTokenAmount:{amount:String(f.reserve.amount),decimals:6}}];
 if(f.developerBaseUnits){
  const {addStandardDeveloperEscrow}=await import('./custody-developer-event.mjs');
  addStandardDeveloperEscrow({accounts:f.accounts,transaction:event.transaction,keys,program,mint,creator:input.creator.publicKey,
   amount:BigInt(f.developerBaseUnits),reserveAmount:f.reserve.amount});
 }
 connection.getAccountInfoAndContext=async address=>({context:context(),value:f.accounts.get(String(address))||null});
 connection.getFeeForMessage=async()=>({context:context(),value:5000});
 connection.getMinimumBalanceForRentExemption=async()=>1000;
 connection.getBalanceAndContext=async()=>({context:context(),value:4000000000});
 connection.getLatestBlockhashAndContext=async()=>({context:context(),value:{blockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(90)).publicKey),lastValidBlockHeight:2000}});
 return {policyData:data,registration:{mint:registration.mint,preparationId:f.prepared.preparationId,signature:event.signature,registration:event.record}};
}
export async function custodyStandardAgencySetup(t,references){
 const f=await custodyLaunchBootstrapFixture(t,{...references,agency:true});
 const wallet=createCustodyLaunchWallet({custodyResident:f.custodyOwner}),producer=createLaunchSetupProducer({custodyResident:f.custodyOwner}),vault=createCustodyPreparationProducer({custodyResident:f.custodyOwner});
 t.after(async()=>{for(const owner of [wallet,producer,vault]){owner.stop();await owner.drain();}});
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction;
 tx.signatures.forEach(sig=>sig.fill(0));
 const {capture,preparation:walletPreparation}=await wallet.prepare({...f.request,transactionBase64:Buffer.from(tx.serialize()).toString('base64'),registration:structuredClone(f.registration)});
 await wallet.submitWallet({capture,walletTransactionBase64:f.request.transactionBase64});
 const intake=createStandardLaunchIntake({custodyResident:f.custodyOwner});
 t.after(async()=>{intake.stop();await intake.drain();});
 const tightBalance=async()=>({context:{slot:f.clock.slot+1},value:3000006000});
 f.connection.getBalanceAndContext=tightBalance;
 const send=f.connection.sendRawTransaction;
 f.connection.sendRawTransaction=async bytes=>{
  assert.equal(Buffer.from(bytes).toString('base64'),f.request.transactionBase64);
  return f.request.registration.signature;
 };
 const sent=await intake.request('submit',{mint:f.request.mint,preparationId:walletPreparation.preparationId});
 assert.equal(sent.status,'submitted');f.connection.sendRawTransaction=send;
 const {registration,policyData}=await addStandardAgencyEvent(f);
 if(references?.releasedBeforeSetup===true){
  const {observeExternalDeveloperRelease}=await import('./custody-developer-event.mjs');
  observeExternalDeveloperRelease(f);
 }
 const setup=await producer.recordNativeCreation(registration);
 f.connection.getBalanceAndContext=tightBalance;
 const preparation=await vault.prepare({kind:'reward-vault',inputs:{mint:registration.mint}});
 const {request}=await vault.resolveForReservation({preparationId:preparation.preparationId});
 return {...f,setup,registration,policyData,preparation,request};
}
