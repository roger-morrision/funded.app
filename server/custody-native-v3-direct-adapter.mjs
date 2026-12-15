// One settlement allocation, one exact SOL disbursement. Operations and
// referrals atomically create and consume the immutable approval in this wire.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {prepareCustodyDirectIntent,requireCustodyV3FundingTerms,requireCustodyV3FundingIntent} from './custody-v3-funding-intent.mjs';
import {buildDirectMessage,directAdapter} from './custody-standard-disbursement.mjs';
import {verifyStandardAutomation,verifyStandardFundingPolicy} from './custody-standard-funding.mjs';
import {deriveSolCreditV3} from '../mint-router-v3-token.js';
import {deriveMintAutomationV3} from '../mint-automation-v3.js';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';
import {requireCustodyNativeTerminalConnection} from './custody-native-proof.mjs';

const key=v=>new PublicKey(v),safe=v=>Number.isSafeInteger(v)&&v>=0;
async function source({store,generation,collectionSignature,kind}){
  const {intent}=await prepareCustodyDirectIntent({store,generation,collectionSignature,kind});
  const descriptor=requireCustodyV3FundingIntent(intent,{store,generation}),terms=requireCustodyV3FundingTerms(intent,{store,generation});
  assert(descriptor.standard&&terms.standardAgency);
  return{descriptor,terms};
}
function requestFor(d,terms,blockhash,lastValidBlockHeight){
  assert(String(key(blockhash))===blockhash&&safe(lastValidBlockHeight)&&lastValidBlockHeight>0);
  const {programId,programDataSha256,mint,authority,generationId,generationIdentityDigest,genesisHash,intentId,intentHash,sourceHash}=d;
  const {transaction}=buildDirectMessage(d,terms,blockhash),{kind,recipient}=d.allocation,collectionSignature=d.collection.signature;
  const input={programId,programDataSha256,mint,collectionSignature,kind,blockhash,lastValidBlockHeight};
  return{version:1,generationId,generationIdentityDigest,genesisHash,authority,intentId,intentHash,family:'reward',phase:'disbursement',
    resourceKey:'v3-direct:'+programId+':'+mint+':'+collectionSignature+':'+kind,sources:[{kind:'protected-v3-launch',mint,sourceHash}],
    receivingWallets:[recipient],adapter:{kind:directAdapter,input},
    transactionBase64:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
}
export async function prepareCustodyDirectRequest(options){
  const {descriptor,terms}=await source(options);
  return requestFor(descriptor,terms,options.blockhash,options.lastValidBlockHeight);
}
const system=account=>account?.owner?.equals(SystemProgram.programId)&&account.executable===false&&!account.data.length&&safe(account.lamports);
async function accounts(connection,d,terms,built,slot){
  const {programId,mint,authority,allocation:a}=d;
  const inventory={policy:built.policy.address,auto:deriveMintAutomationV3(programId,mint),credit:deriveSolCreditV3(programId,mint),
    payer:key(authority),vault:built.vault,recipient:key(a.recipient),withdrawal:built.withdrawal,...(a.category?{approval:built.approval}:{})};
  const addresses=Object.values(inventory);
  assert(new Set(addresses.map(String)).size===addresses.length);
  const read=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot:slot});
  assert(safe(read.context?.slot)&&read.context.slot>=slot&&read.value.length===addresses.length);
  const rows=Object.fromEntries(Object.keys(inventory).map((name,i)=>[name,read.value[i]]));
  assert(rows.credit===null&&system(rows.payer)&&system(rows.vault)&&(!rows.recipient||system(rows.recipient)));
  verifyStandardAutomation(rows.auto,d,terms);
  const p=verifyStandardFundingPolicy(rows.policy,d,terms);
  return{rows,p,slot:read.context.slot,byAddress:new Map(addresses.map((addr,i)=>[String(addr),read.value[i]]))};
}
async function quote({context,request,wire},preparation){
  const {store,generation,connection}=context,owned=requireDevnetGenerationAdmission(generation);
  assert(owned.context.connection===connection&&owned.store===store);
  const {collectionSignature,kind,blockhash,lastValidBlockHeight}=request.adapter.input;
  const {descriptor:d,terms}=await source({store,generation,collectionSignature,kind}),a=d.allocation;
  const expected=requestFor(d,terms,blockhash,lastValidBlockHeight);
  const {transaction,built,wallet}=buildDirectMessage(d,terms,blockhash);
  assert(same({...request,transactionBase64:expected.transactionBase64},expected)&&wire.message.equals(transaction.serializeMessage()));
  assert(same(wire.requiredSigners,wallet?[wallet,d.authority]:[d.authority]));
  if(preparation)assert(wallet&&!wire.signatures.length);
  else if(wallet)assert(wire.signatures.length===1&&wire.signatures[0].publicKey===wallet);
  else assert(wire.signatures.length===0);
  const read=await accounts(connection,d,terms,built,d.settlement.slot),{p,rows}=read;
  assert(rows.withdrawal===null&&(!a.category||rows.approval===null));
  const amount=BigInt(a.amount);
  assert(p.paidLamports[a.category]-p.withdrawnLamports[a.category]>=amount);
  if(!a.category)assert(p.directedCeilings[0]-p.directedReleased[0]>=amount);
  const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:read.slot});
  const message=transaction.compileMessage(),minimum=Math.max(read.slot,code.programDataContextSlot);
  const fee=await finalizedMessageFee(connection,message,minimum);
  assert(safe(fee.context?.slot)&&fee.context.slot>=minimum&&safe(fee.value)&&fee.value>0&&fee.value<=5000*wire.requiredSigners.length);
  const commitment={commitment:'finalized',minContextSlot:fee.context.slot};
  const [valid,height,floor,withdrawalRent,approvalRent]=await Promise.all([connection.isBlockhashValid(blockhash,commitment),connection.getBlockHeight(commitment),
    connection.getMinimumBalanceForRentExemption(0,'finalized'),connection.getMinimumBalanceForRentExemption(121,'finalized'),
    a.category?connection.getMinimumBalanceForRentExemption(124,'finalized'):0]);
  assert(valid.value===true&&safe(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=lastValidBlockHeight);
  assert(safe(floor)&&floor>0&&safe(withdrawalRent)&&withdrawalRent>0&&safe(approvalRent)&&(!a.category||approvalRent>0));
  assert(BigInt(rows.vault.lamports)-BigInt(floor)>=amount);
  if(wallet)assert(system(rows.recipient)&&rows.recipient.lamports-fee.value>=floor,'The earning wallet must be able to pay its network fee.');
  else assert(BigInt(rows.recipient?.lamports||0)+amount>=BigInt(floor));
  const before={slot:read.slot,floor,withdrawn:String(p.withdrawnLamports[a.category]),released:String(p.directedReleased[0])};
  const rentItems=[{kind:'v3-withdrawal',address:String(built.withdrawal),space:121,lamports:String(withdrawalRent)}];
  if(a.category)rentItems.push({kind:'v3-approval',address:String(built.approval),space:124,lamports:String(approvalRent)});
  const rent=BigInt(approvalRent)+BigInt(withdrawalRent);
  const checked=await source({store,generation,collectionSignature,kind});
  assert(same(checked,{descriptor:d,terms}));
  return{family:'reward',phase:'disbursement',intentId:d.intentId,intentHash:d.intentHash,resourceKey:expected.resourceKey,
    quote:{version:1,phase:'disbursement',intentHash:d.intentHash,beforeHash:hash(before),feePayer:wallet||d.authority,networkFeeLamports:String(fee.value),
      priorityFeeLamports:'0',authorityRentLamports:String(rent),walletRentLamports:'0',rentItems,
      maximumAuthorityDebitLamports:String(rent+BigInt(wallet?0:fee.value)),maximumWalletDebitLamports:String(wallet?fee.value:0)},
    source:{version:1,financialAdmission:false,v3Direct:{descriptor:d,terms,before}},minimumSlot:valid.context.slot,
    policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:'exclusive'},
    resolvedAccountKeys:message.accountKeys.map(String),economicAliases:['v3-allocation-member:v1:'+d.programId+':'+d.mint+':'+collectionSignature+':'+kind]};
}
// A preview never mints a quote capability and is ineligible for reservation.
export const reviewDirectWalletPreparation=input=>quote(input,true);
export const verifyCustodyDirectQuote=input=>quote(input,false);

export async function verifyCustodyDirectTerminal({context,descriptor:original}){
  const {connection,generation}=context;
  assert.equal(requireCustodyNativeTerminalConnection(context),requireDevnetGenerationAdmission(generation).context.connection);
  const {descriptor:d,terms,before}=original.quote.nativeSource.v3Direct,{quote:q}=original.quote,a=d.allocation;
  const {blockhash,lastValidBlockHeight}=original.request.adapter.input;
  const expected=requestFor(d,terms,blockhash,lastValidBlockHeight);
  assert(same({...original.request,transactionBase64:expected.transactionBase64},expected));
  const {transaction,built,wallet}=buildDirectMessage(d,terms,blockhash),signature=original.original.signature;
  const tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  assert(tx.slot>=before.slot&&safe(tx.blockTime)&&tx.blockTime>0&&Buffer.from(tx.transaction.message.serialize()).equals(transaction.serializeMessage()));
  const {preBalances:pre,postBalances:post,fee,preTokenBalances,postTokenBalances}=tx.meta;
  assert(!preTokenBalances?.length&&!postTokenBalances?.length&&String(fee)===q.networkFeeLamports);
  const keys=transaction.compileMessage().accountKeys.map(String),amount=BigInt(a.amount),rent=BigInt(q.authorityRentLamports);
  const deltas=new Map([[d.authority,-rent-BigInt(wallet?0:fee)],[a.recipient,amount-BigInt(wallet?fee:0)],[String(built.vault),-amount]]);
  for(const item of q.rentItems){
    assert.equal(pre[keys.indexOf(item.address)],0);
    deltas.set(item.address,BigInt(item.lamports));
  }
  assert.equal(deltas.size,a.category?5:4);
  assert(post[keys.indexOf(String(built.vault))]>=before.floor&&post[keys.indexOf(a.recipient)]>=before.floor);
  if(wallet)assert(pre[0]-fee>=before.floor);
  for(const [index,name] of keys.entries())assert.equal(BigInt(post[index])-BigInt(pre[index]),deltas.get(name)||0n);
  const program=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:tx.slot});
  const read=await accounts(connection,d,terms,built,Math.max(tx.slot,program.programDataContextSlot));
  assert(read.p.withdrawnLamports[a.category]>=BigInt(before.withdrawn)+amount);
  if(!a.category)assert(read.p.directedReleased[0]>=BigInt(before.released)+amount);
  const records=[];
  for(const item of q.rentItems){
    const account=read.byAddress.get(item.address);
    assert(account?.owner.equals(key(d.programId))&&account.executable===false&&account.data.length===item.space&&BigInt(account.lamports)>=BigInt(item.lamports));
    if(item.kind==='v3-approval'){
      const [address,bump]=PublicKey.findProgramAddressSync([Buffer.from('mint-approval-v3'),key(d.mint).toBuffer(),Buffer.from(a.withdrawalId,'hex')],key(d.programId));
      assert(String(address)===item.address&&account.data[115]===bump);
    }
    assert.equal(Buffer.from(account.data).readBigInt64LE(item.space-8),BigInt(tx.blockTime));
    records.push({address:item.address,dataBase64:Buffer.from(account.data).toString('base64'),nativeCreationLamports:item.lamports});
  }
  const view={getAccountInfo:async address=>read.byAddress.get(String(address))??null};
  const proof=await loadFinalizedV3RewardFunding({connection:view,transaction:tx,signature,programId:d.programId,mint:d.mint,authority:d.authority,
    creator:terms.creator,initialAuthority:d.authority,withdrawalId:Buffer.from(a.withdrawalId,'hex'),category:a.category,beneficiary:a.beneficiary,
    amount,holderAmount:0n,recipient:a.recipient,split:terms.split,protectedPolicy:true,cluster:'devnet'});
  assert(proof?.signature===signature&&proof.balanceDeltaVerified&&proof.authorization==='immutable-mint-automation'
    &&proof.feePayer===q.feePayer&&proof.feeLamports===fee&&proof.slot===tx.slot);
  return{outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:program.programDataContextSlot,accountContextSlot:read.slot,
    actualAuthorityDebitLamports:String(rent+BigInt(wallet?0:fee)),actualWalletDebitLamports:String(wallet?fee:0),
    nativeEvidence:{kind:'exact-standard-direct-sol-v1',allocation:d,proof,records}};
}
