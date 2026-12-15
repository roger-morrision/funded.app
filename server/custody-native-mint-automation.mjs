// Separate one-time setup. No principal transfer, payer substitution or funding
// instruction is accepted in this original.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {isDirectCategory} from './custody-standard-disbursement.mjs';
import {prepareCustodyDirectIntent,prepareCustodyV3FundingIntent,requireCustodyV3FundingTerms,requireCustodyV3FundingIntent} from './custody-v3-funding-intent.mjs';
import {automationInput,buildManagedAutomation,verifyStandardFundingPolicy,verifyStandardAutomation} from './custody-standard-funding.mjs';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {requireCustodyNativeTerminalConnection} from './custody-native-proof.mjs';
import {deriveSolCreditV3} from '../mint-router-v3-token.js';

const key=value=>new PublicKey(value),safe=value=>Number.isSafeInteger(value)&&value>=0;
function requestFor(d,terms,blockhash,lastValidBlockHeight){
  assert(d.standard&&safe(lastValidBlockHeight)&&lastValidBlockHeight>0&&String(key(blockhash))===blockhash);
  const {programId,programDataSha256,authority,mint,generationId,generationIdentityDigest,genesisHash,sourceHash}=d;
  const built=buildManagedAutomation(d,terms,blockhash);
  const input={programId,programDataSha256,mint,collectionSignature:d.collection.signature,kind:d.allocation.kind,blockhash,lastValidBlockHeight};
  return{version:1,generationId,generationIdentityDigest,genesisHash,authority,family:'reward',phase:'automation',
    intentHash:built.intentHash,intentId:built.intentId,resourceKey:'mint-automation-v3:'+programId+':'+mint,
    sources:[{kind:'protected-v3-launch',mint,sourceHash}],receivingWallets:[],adapter:{kind:'v3-mint-automation',input},
    transactionBase64:built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
}
async function sourceOf({store,generation,collectionSignature,kind}){
  assert(!isDirectCategory(kind)||kind==='operations','Manual claims cannot initiate authority-funded automation.');
  const {intent}=await (isDirectCategory(kind)?prepareCustodyDirectIntent:prepareCustodyV3FundingIntent)({store,generation,collectionSignature,kind});
  const descriptor=requireCustodyV3FundingIntent(intent,{store,generation}),terms=requireCustodyV3FundingTerms(intent,{store,generation});
  assert(descriptor.standard&&terms.standardAgency);
  return{descriptor,terms};
}
export async function prepareCustodyMintAutomationRequest(options){
  assert(Object.keys(options).sort().join('|')==='blockhash|collectionSignature|generation|kind|lastValidBlockHeight|store');
  const {descriptor,terms}=await sourceOf(options);
  return requestFor(descriptor,terms,options.blockhash,options.lastValidBlockHeight);
}
async function snapshot(connection,d,terms,built,minContextSlot,exists){
  const addresses=[key(d.authority),built.automation,automationInput(d,terms).policy,deriveSolCreditV3(d.programId,d.mint)];
  const read=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot});
  assert(safe(read.context?.slot)&&read.context.slot>=minContextSlot&&read.value.length===addresses.length);
  const [payer,auto,policy,credit]=read.value;
  assert(credit===null&&payer?.owner.equals(SystemProgram.programId)&&payer.executable===false&&!payer.data.length);
  const current=verifyStandardFundingPolicy(policy,d,terms);
  if(exists)verifyStandardAutomation(auto,d,terms);
  else{
    assert.equal(auto,null,'Existing automation must be verified without creating a new original.');
    const a=d.allocation;
    assert(current.paidLamports[a.category]-current.withdrawnLamports[a.category]>=BigInt(a.amount));
    if(a.kind==='holder-reward')assert(current.directedCeilings[1]-current.directedReleased[1]>=BigInt(a.amount));
  }
  return{slot:read.context.slot,auto};
}
export async function verifyCustodyMintAutomationQuote({context,request,wire}){
  try{
    const {store,generation,connection}=context;
    assert.equal(requireDevnetGenerationAdmission(generation).context.connection,connection);
    const {collectionSignature,kind,blockhash,lastValidBlockHeight}=request.adapter.input;
    const approved=await sourceOf({store,generation,collectionSignature,kind}),{descriptor:d,terms}=approved;
    assert(same(request,requestFor(d,terms,blockhash,lastValidBlockHeight)));
    const built=buildManagedAutomation(d,terms,blockhash),message=built.transaction.compileMessage();
    assert(wire.message.equals(built.transaction.serializeMessage())&&same(wire.requiredSigners,[d.authority])&&!wire.signatures.length);
    const before=await snapshot(connection,d,terms,built,d.settlement.slot,false);
    const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:before.slot});
    const minContextSlot=Math.max(before.slot,code.programDataContextSlot);
    const fee=await finalizedMessageFee(connection,message,minContextSlot);
    assert(safe(fee.context?.slot)&&fee.context.slot>=minContextSlot&&safe(fee.value)&&fee.value>0&&fee.value<=5000);
    const commitment={commitment:'finalized',minContextSlot:fee.context.slot};
    const [valid,height,rent]=await Promise.all([connection.isBlockhashValid(blockhash,commitment),connection.getBlockHeight(commitment),
      connection.getMinimumBalanceForRentExemption(233,'finalized')]);
    assert(valid?.value===true&&safe(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=lastValidBlockHeight&&safe(rent)&&rent>0);
    assert(same(approved,await sourceOf({store,generation,collectionSignature,kind})));
    const quote={version:1,phase:'automation',intentHash:built.intentHash,beforeHash:hash(before),feePayer:d.authority,networkFeeLamports:String(fee.value),
      authorityRentLamports:String(rent),walletRentLamports:'0',priorityFeeLamports:'0',maximumAuthorityDebitLamports:String(BigInt(rent)+BigInt(fee.value)),
      maximumWalletDebitLamports:'0',rentItems:[{kind:'mint-automation',address:String(built.automation),space:233,lamports:String(rent)}]};
    return{family:'reward',phase:request.phase,intentHash:built.intentHash,intentId:built.intentId,resourceKey:request.resourceKey,quote,
      source:{version:1,financialAdmission:false,mintAutomation:{...approved,beforeSlot:before.slot}},
      minimumSlot:valid.context.slot,policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:'exclusive'},
      economicAliases:[request.resourceKey],resolvedAccountKeys:message.accountKeys.map(String)};
  }catch{return null;}
}
export async function verifyCustodyMintAutomationTerminal({context,descriptor}){
  const {generation,connection}=context;
  assert.equal(requireCustodyNativeTerminalConnection(context),requireDevnetGenerationAdmission(generation).context.connection);
  const {request,quote,original}=descriptor,{descriptor:d,terms,beforeSlot}=quote.nativeSource.mintAutomation,{blockhash,lastValidBlockHeight}=request.adapter.input;
  assert(same(request,requestFor(d,terms,blockhash,lastValidBlockHeight)));
  const built=buildManagedAutomation(d,terms,blockhash),signed=Transaction.from(Buffer.from(original.transactionBase64,'base64'));
  assert(signed.verifySignatures()&&signed.serializeMessage().equals(built.transaction.serializeMessage()));
  const tx=await connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  assert(tx.slot>=beforeSlot&&tx.meta.err===null&&!tx.meta.preTokenBalances?.length&&!tx.meta.postTokenBalances?.length);
  const names=tx.transaction.message.accountKeys.map(String),rent=quote.quote.authorityRentLamports;
  const deltas=new Map([[d.authority,-BigInt(quote.maximumAuthorityDebitLamports)],[String(built.automation),BigInt(rent)]]);
  assert.equal(tx.meta.preBalances[names.indexOf(String(built.automation))],0);
  names.forEach((name,n)=>assert.equal(BigInt(tx.meta.postBalances[n])-BigInt(tx.meta.preBalances[n]),deltas.get(name)??0n));
  const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:tx.slot});
  const read=await snapshot(connection,d,terms,built,Math.max(tx.slot,code.programDataContextSlot),true);
  assert(safe(read.auto.lamports)&&BigInt(read.auto.lamports)>=BigInt(rent));
  return{outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:read.slot,
    actualAuthorityDebitLamports:quote.maximumAuthorityDebitLamports,actualWalletDebitLamports:'0',
    nativeEvidence:{kind:'exact-mint-automation-v3',mint:d.mint,automation:String(built.automation),recipients:terms.recipients,
      immutableDataHash:hash(Buffer.from(read.auto.data).toString('base64')),referralSnapshotHash:d.standard.referralSnapshotHash}};
}
