// Fixed native facts only. No grant, verifier callback, signer or sender API.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {prepareCustodyV3FundingIntent,requireCustodyV3FundingIntent,requireCustodyV3FundingTerms} from './custody-v3-funding-intent.mjs';
import {buildV3PolicyDisbursement} from './v3-policy-builders.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';
import {verifyStandardAutomation,verifyStandardFundingPolicy} from './custody-standard-funding.mjs';
import {deriveSolCreditV3} from '../mint-router-v3-token.js';
import {deriveMintAutomationV3} from '../mint-automation-v3.js';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';

const key=v=>new PublicKey(v),safe=v=>Number.isSafeInteger(v)&&v>=0;
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
function exact(value,names){assert(value&&typeof value==='object'&&!Array.isArray(value)&&same(Object.keys(value).sort(),names.slice().sort()),'Exact fixed V3 funding schema required.');}
function actual(context){
 const identity=requirePostgresStoreIdentity(context.store),owned=requireDevnetGenerationAdmission(context.generation);context.generation.assertStoreBindings({store:context.store});
 assert(requirePostgresStoreIdentity(owned.store)===identity&&context.connection===owned.context.connection,'Actual V3 funding owner and native connection required.');return owned;
}
function transaction(d,terms,input){
 assert((terms.split?.agencyPercent!==undefined)===Boolean(d.standard)&&Boolean(d.standard)===Boolean(terms.standardAgency),'Only a pinned Standard agency may fund an agency mint.');
 return buildManagedFundingMessage(d,terms,input);
}
export function buildManagedFundingMessage(d,terms,input){
 const a=d.allocation,built=buildV3PolicyDisbursement({programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,withdrawalId:Buffer.from(a.withdrawalId,'hex'),category:a.category,beneficiary:a.beneficiary,amount:BigInt(a.amount),holderAmount:BigInt(a.holderAmount),recipient:a.recipient,split:terms.split,auto:true});
 return{built,transaction:new Transaction({feePayer:key(d.authority),recentBlockhash:input.blockhash}).add(built.instruction)};
}
function identities(d){return{family:'reward',intentId:d.intentId,intentHash:d.intentHash,phase:'funding',resourceKey:`v3-allocation:${d.programId}:${d.mint}:${d.collection.signature}:${d.allocation.kind}`};}
function pins(request,d){
 for(const[name,value]of Object.entries({...identities(d),generationId:d.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:d.genesisHash,authority:d.authority}))assert.equal(request[name],value,'V3 custody request differs from native allocation.');
 assert(same(request.sources,[{kind:'protected-v3-launch',mint:d.mint,sourceHash:d.sourceHash}])&&same(request.receivingWallets,[d.allocation.recipient]),'V3 custody source or receiving vault differs.');
}
export async function prepareCustodyV3FundingRequest(options){
 exact(options,['store','generation','collectionSignature','kind','blockhash','lastValidBlockHeight']);
 const {store,generation,collectionSignature,kind,blockhash,lastValidBlockHeight}=options,owned=requireDevnetGenerationAdmission(generation);
 actual({store,generation,connection:owned.context.connection});assert(String(key(blockhash))===blockhash&&safe(lastValidBlockHeight)&&lastValidBlockHeight>0);
 const prepared=await prepareCustodyV3FundingIntent({store,generation,collectionSignature,kind}),d=requireCustodyV3FundingIntent(prepared.intent,{store,generation}),terms=requireCustodyV3FundingTerms(prepared.intent,{store,generation});
 const input={programId:d.programId,programDataSha256:d.programDataSha256,mint:d.mint,collectionSignature,kind,blockhash,lastValidBlockHeight},{transaction:tx}=transaction(d,terms,input);
 return{version:1,generationId:d.generationId,generationIdentityDigest:d.generationIdentityDigest,genesisHash:d.genesisHash,authority:d.authority,...identities(d),sources:[{kind:'protected-v3-launch',mint:d.mint,sourceHash:d.sourceHash}],receivingWallets:[d.allocation.recipient],adapter:{kind:'v3-reward-funding-sol',input},transactionBase64:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
}
const snap=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;
async function accounts(connection,names,minimum){
 const read=await connection.getMultipleAccountsInfoAndContext(names.map(key),{commitment:'finalized',minContextSlot:minimum});assert(safe(read?.context?.slot)&&read.context.slot>=minimum&&read.value?.length===names.length,'Finalized V3 funding account context required.');
 return{slot:read.context.slot,accounts:Object.fromEntries(names.map((name,index)=>[name,snap(read.value[index])]))};
}
const restore=row=>row?{owner:key(row.owner),executable:row.executable,data:Buffer.from(row.dataBase64,'base64'),lamports:Number(row.lamports)}:null;
const standardKeys=(d,built)=>[String(built.policy.address),String(deriveMintAutomationV3(d.programId,d.mint)),String(deriveSolCreditV3(d.programId,d.mint))];
function agencyDependencies(d,terms,built,rows,terminal=false,before=null){
 const [policy,auto,credit]=standardKeys(d,built);
 assert.equal(rows[credit],null,'Paired conversion credit requires a separate funding path.');
 verifyStandardAutomation(restore(rows[auto]),d,terms);
 const p=verifyStandardFundingPolicy(restore(rows[policy]),d,terms),a=d.allocation,n=BigInt(a.amount);
 assert(a.kind==='community'?a.category===5&&a.beneficiary===7&&a.holderAmount==='0':a.kind==='holder-reward'?a.category===0&&a.beneficiary===1&&a.holderAmount===a.amount
  :a.kind==='creator-reward'&&a.category===0&&a.beneficiary===1&&a.holderAmount==='0');
 if(terminal){
  const prior=verifyStandardFundingPolicy(restore(before.accounts[policy]),d,terms);
  assert(p.withdrawnLamports[a.category]>=prior.withdrawnLamports[a.category]+n);
  if(a.category===0)assert(p.directedReleased[1]>=prior.directedReleased[1]+n);
 }else{
  assert(p.paidLamports[a.category]-p.withdrawnLamports[a.category]>=n);
  if(a.category===0)assert(p.directedCeilings[1]-p.directedReleased[1]>=n);
 }
}
function dependencies(d,terms,built,before){
 if(d.standard)agencyDependencies(d,terms,built,before.accounts);
 const rows=before.accounts,authority=rows[d.authority],vault=rows[String(built.vault)],reward=rows[d.allocation.recipient],automation=rows[String(deriveMintAutomationV3(d.programId,d.mint))];
 assert(authority?.owner===String(SystemProgram.programId)&&authority.executable===false&&authority.dataBase64===''&&safe(Number(authority.lamports)),'Native V3 funding fee payer invalid.');
 assert(vault?.owner===String(SystemProgram.programId)&&vault.executable===false&&vault.dataBase64===''&&BigInt(vault.lamports)>=BigInt(d.allocation.amount),'Native category vault lacks its allocated SOL.');
 const rewardData=Buffer.from(reward?.dataBase64||'','base64'),[,rewardBump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key(d.authority).toBuffer(),key(d.mint).toBuffer()],key(d.programId));
 assert(reward?.owner===d.programId&&reward.executable===false&&rewardData.length===73&&rewardData.subarray(0,8).equals(disc('RewardVault'))&&rewardData.subarray(8,40).equals(key(d.authority).toBuffer())&&rewardData.subarray(40,72).equals(key(d.mint).toBuffer())&&rewardData[72]===rewardBump,'Initialized native reward vault required.');
 const autoData=Buffer.from(automation?.dataBase64||'','base64'),[,autoBump]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),key(d.mint).toBuffer()],key(d.programId));
 assert(automation?.owner===d.programId&&automation.executable===false&&autoData.length===233&&autoData.subarray(0,8).toString('hex')==='668959b59cb1e7ba'&&autoData.subarray(8,40).equals(key(d.mint).toBuffer())&&autoData.subarray(40,72).equals(key(terms.creator).toBuffer())&&autoData.subarray(72,104).equals(built.policy.address.toBuffer())&&autoData[232]===autoBump,'Initialized immutable V3 automation required.');
 assert(rows[String(built.withdrawal)]===null,'Existing V3 withdrawal must reconcile its retained original.');
}
export async function verifyCustodyV3FundingQuote({context,request,wire}){
 try{
  actual(context);exact(request.adapter,['kind','input']);assert.equal(request.adapter.kind,'v3-reward-funding-sol');const input=request.adapter.input;
  exact(input,['programId','programDataSha256','mint','collectionSignature','kind','blockhash','lastValidBlockHeight']);assert(safe(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0);
  const prepared=await prepareCustodyV3FundingIntent({store:context.store,generation:context.generation,collectionSignature:input.collectionSignature,kind:input.kind}),d=requireCustodyV3FundingIntent(prepared.intent,{store:context.store,generation:context.generation}),terms=requireCustodyV3FundingTerms(prepared.intent,{store:context.store,generation:context.generation});
  for(const name of ['programId','programDataSha256','mint'])assert.equal(input[name],d[name]);pins(request,d);const {built,transaction:expected}=transaction(d,terms,input),message=expected.compileMessage();
  assert(wire.message.equals(expected.serializeMessage())&&same(wire.requiredSigners,[d.authority])&&wire.signatures.length===0,'Exact unsigned authority-funded V3 message required.');
  const names=[...new Set([...message.accountKeys.filter((_key,index)=>message.isAccountWritable(index)).map(String),String(deriveMintAutomationV3(d.programId,d.mint)),...(d.standard?standardKeys(d,built):[])])],before=await accounts(context.connection,names,d.settlement.slot);dependencies(d,terms,built,before);
  const code=await finalizedRewardProgramContext({connection:context.connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:before.slot}),fee=await finalizedMessageFee(context.connection,message,Math.max(before.slot,code.programDataContextSlot));
  assert(safe(fee?.value)&&fee.value>0&&(!d.standard||fee.value<=5000)&&safe(fee.context?.slot)&&fee.context.slot>=before.slot&&fee.context.slot>=code.programDataContextSlot,'Exact native V3 network fee required.');
  const [valid,height,rent]=await Promise.all([context.connection.isBlockhashValid(input.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),context.connection.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot}),context.connection.getMinimumBalanceForRentExemption(121,'finalized')]);
  assert(valid?.value===true&&safe(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=input.lastValidBlockHeight&&safe(rent)&&rent>0,'Exact V3 funding lifetime and receipt rent required.');
  if(d.standard){
   // The agency program only permits withdrawals from the rent-exempt surplus.
   // Pin that floor to this original so later rent changes cannot change replay.
   const floor=await context.connection.getMinimumBalanceForRentExemption(0,'finalized');
   const balance=Number(before.accounts[String(built.vault)].lamports);
   assert(safe(floor)&&floor>0&&safe(balance)&&BigInt(balance)-BigInt(floor)>=BigInt(d.allocation.amount),'Standard category vault must retain system rent.');
   before.categoryRentFloor=floor;
  }
  const checked=await prepareCustodyV3FundingIntent({store:context.store,generation:context.generation,collectionSignature:input.collectionSignature,kind:input.kind});assert(same(checked.descriptor,d),'V3 native allocation changed during quote.');actual(context);
  const quote={version:1,phase:'funding',intentHash:d.intentHash,beforeHash:hash(before),feePayer:d.authority,networkFeeLamports:String(fee.value),priorityFeeLamports:'0',authorityRentLamports:String(rent),walletRentLamports:'0',rentItems:[{kind:'v3-withdrawal',address:String(built.withdrawal),space:121,lamports:String(rent)}],maximumAuthorityDebitLamports:String(BigInt(fee.value)+BigInt(rent)),maximumWalletDebitLamports:'0'};
  return{...identities(d),quote,source:{version:1,financialAdmission:false,v3Funding:{descriptor:d,terms,before}},minimumSlot:Math.max(fee.context.slot,valid.context.slot),policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:'exclusive'},resolvedAccountKeys:message.accountKeys.map(String),economicAliases:[`v3-allocation-member:v1:${d.programId}:${d.mint}:${d.collection.signature}:${d.allocation.kind}`]};
 }catch{return null;}
}
export async function verifyCustodyV3FundingTerminal({context,descriptor}){
 try{
  const saved=descriptor.quote.nativeSource.v3Funding,{descriptor:d,terms,before}=saved,request=descriptor.request,input=request.adapter.input;assert(request.adapter.kind==='v3-reward-funding-sol');pins(request,d);
  const {built,transaction:expected}=transaction(d,terms,input),original=descriptor.original,tx=Transaction.from(Buffer.from(original.transactionBase64,'base64'));assert(tx.verifySignatures()&&tx.serializeMessage().equals(expected.serializeMessage())&&tx.signatures.length===1&&String(tx.signatures[0].publicKey)===d.authority);
  const [observed,statuses]=await Promise.all([context.connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),context.connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true})]),status=statuses?.value?.[0];
  assert(observed?.meta?.err===null&&safe(observed.slot)&&observed.slot>=before.slot&&status?.err===null&&status.confirmationStatus==='finalized'&&status.slot===observed.slot&&safe(statuses.context?.slot)&&statuses.context.slot>=observed.slot&&same(observed.transaction.signatures,[original.signature])&&Buffer.from(observed.transaction.message.serialize()).equals(tx.serializeMessage()));
  const native={...observed,transaction:{message:tx.compileMessage(),signatures:[...observed.transaction.signatures]},meta:structuredClone(observed.meta)},keys=tx.compileMessage().accountKeys.map(String),pre=native.meta.preBalances,post=native.meta.postBalances,fee=descriptor.quote.quote.networkFeeLamports,rent=descriptor.quote.quote.authorityRentLamports;
  assert(!(native.meta.loadedAddresses?.writable?.length||native.meta.loadedAddresses?.readonly?.length)&&!(native.meta.preTokenBalances?.length||native.meta.postTokenBalances?.length)&&String(native.meta.fee)===fee&&pre?.length===keys.length&&post?.length===keys.length&&pre.every(safe)&&post.every(safe));
  const expectedDeltas=new Map([[d.authority,-BigInt(fee)-BigInt(rent)],[String(built.vault),-BigInt(d.allocation.amount)],[d.allocation.recipient,BigInt(d.allocation.amount)],[String(built.withdrawal),BigInt(rent)]]);assert.equal(expectedDeltas.size,4);
  keys.forEach((name,index)=>assert(BigInt(post[index])-BigInt(pre[index])===(expectedDeltas.get(name)||0n),'V3 funding has unrelated native movement.'));
  if(d.standard)assert(safe(before.categoryRentFloor)&&before.categoryRentFloor>0&&post[keys.indexOf(String(built.vault))]>=before.categoryRentFloor);
  const code=await finalizedRewardProgramContext({connection:context.connection,cluster:'devnet',programId:d.programId,expectedProgramDataSha256:d.programDataSha256,transactionSlot:native.slot});
  const receipt=await accounts(context.connection,[String(built.withdrawal),...(d.standard?standardKeys(d,built):[])],Math.max(native.slot,code.programDataContextSlot)),record=receipt.accounts[String(built.withdrawal)];assert(record?.owner===d.programId&&record.executable===false&&Buffer.from(record.dataBase64,'base64').length===121&&BigInt(record.lamports)>=BigInt(rent));
  if(d.standard){
   agencyDependencies(d,terms,built,receipt.accounts,true,before);
   assert.equal(pre[keys.indexOf(String(built.withdrawal))],0);
   assert(safe(native.blockTime)&&native.blockTime>0&&Buffer.from(record.dataBase64,'base64').readBigInt64LE(113)===BigInt(native.blockTime));
  }
  const proofConnection=new Proxy(context.connection,{get(target,name){if(name==='getAccountInfo')return async(address,...args)=>d.standard&&Object.hasOwn(receipt.accounts,String(address))?restore(receipt.accounts[String(address)]):String(address)===String(built.withdrawal)?{owner:key(record.owner),executable:record.executable,data:Buffer.from(record.dataBase64,'base64'),lamports:Number(record.lamports)}:target.getAccountInfo(address,...args);const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
  const proof=await loadFinalizedV3RewardFunding({connection:proofConnection,transaction:native,signature:original.signature,programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,initialAuthority:d.authority,withdrawalId:Buffer.from(d.allocation.withdrawalId,'hex'),category:d.allocation.category,beneficiary:d.allocation.beneficiary,amount:BigInt(d.allocation.amount),holderAmount:BigInt(d.allocation.holderAmount),recipient:d.allocation.recipient,split:terms.split,protectedPolicy:true,cluster:'devnet'});assert(proof&&proof.signature===original.signature&&proof.balanceDeltaVerified);
  // Later donations cannot change this original's exact transaction-local rent.
  const immutableReceipt={owner:record.owner,executable:record.executable,dataBase64:record.dataBase64,nativeCreationLamports:rent};
  return{outcome:'succeeded',transactionSlot:native.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:receipt.slot,actualAuthorityDebitLamports:String(BigInt(fee)+BigInt(rent)),actualWalletDebitLamports:'0',nativeEvidence:{kind:'exact-v3-allocation-funding-v1',allocation:d,proof,receipt:immutableReceipt}};
 }catch{return null;}
}
