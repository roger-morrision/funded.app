// Fixed native verifiers only. No cost/proof callback registration or grant API.
import assert from 'node:assert/strict';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {getDevnetGenerationAdmission,requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationSelection} from './devnet-generation-policy.mjs';
import {readDevnetGenerationMarker} from './devnet-generation-registry.mjs';
import {buildPairedClaimTransaction,requirePairedClaimBefore,requirePairedClaimIntent,verifyPairedClaimSignature,pairedClaimDigest,pairedClaimExact} from './paired-claim-intent.mjs';
import {quotePairedClaimCosts} from './paired-claim-costs.mjs';
import {verifyPairedClaimSourceEvidence} from './paired-claim-native-proof.mjs';
import {verifyTradeClaimQuote} from './custody-native-trade-referral.mjs';
import {verifyCustodyRewardQuote} from './custody-native-reward-adapter.mjs';
import {requireCustodyRetainedArchives} from './custody-retained-archives.mjs';
import {verifyCustodyDeveloperQuote} from './custody-native-developer-adapter.mjs';
import {custodyQuotePayers} from './custody-budget-policy.mjs';
import {verifyCustodyDirectQuote} from './custody-native-v3-direct-adapter.mjs';
import {verifyCustodyV3FundingQuote} from './custody-native-v3-funding-adapter.mjs';
import {verifyCustodyMintAutomationQuote} from './custody-native-mint-automation.mjs';
import {verifyCustodyPumpCollectionQuote} from './custody-native-pump-collection-adapter.mjs';
import {verifyCustodyV3SettlementQuote} from './custody-native-v3-settlement-adapter.mjs';
import {verifyCustodyCommunityQuote} from './custody-native-community-adapter.mjs';
import {verifyCustodyAgencyQuote} from './custody-native-agency-adapter.mjs';
import {verifyCustodyLaunchSetupQuote} from './custody-native-launch-setup-adapter.mjs';

const quotes=new WeakMap(),balances=new WeakMap(),key=v=>new PublicKey(v),freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
// Hoisted forwarding avoids reading the paired export during the factory /
// journal / proof module cycle. Hash semantics remain exactly the same.
export function custodyHash(value){return pairedClaimDigest(value);}
export function decodeCustodyWire(encoded){
 assert(typeof encoded==='string'&&encoded.length<=1644);const raw=Buffer.from(encoded,'base64');assert(raw.length<=1232&&raw.toString('base64')===encoded);
 const transaction=VersionedTransaction.deserialize(raw);assert(Buffer.from(transaction.serialize()).equals(raw),'Canonical custody wire required.');
 const message=Buffer.from(transaction.message.serialize()),keys=transaction.message.staticAccountKeys||transaction.message.accountKeys,requiredSigners=keys.slice(0,transaction.message.header.numRequiredSignatures).map(String);
 assert(transaction.signatures.length===requiredSigners.length);const signatures=[];
 transaction.signatures.forEach((sig,n)=>{if(sig.some(v=>v!==0)){verifyPairedClaimSignature(message,Buffer.from(sig),key(requiredSigners[n]));signatures.push({publicKey:requiredSigners[n],signature:bs58.encode(sig)});}});
 return{transaction,message,raw,messageHash:custodyHash(message),wireHash:custodyHash(raw),requiredSigners,signatures};
}
export function resolveCustodyNativeContext({store,generation,connection}){
 const identity=requirePostgresStoreIdentity(store),current=getDevnetGenerationAdmission();if(generation===undefined)generation=current;
 if(!generation){assert(!current&&!validateDevnetGenerationSelection(process.env),'Selected custody generation requires its actual owner.');assert(connection,'Native custody RPC required.');return{store,identity,connection,generation:null,binding:null};}
 const owned=requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store});assert(requirePostgresStoreIdentity(owned.store)===identity);
 assert(!connection||connection===owned.context.connection,'Custody RPC must be the actual generation connection.');return{store,identity,connection:owned.context.connection,generation,binding:generation.publicDescriptor(),policy:owned.policy};
}
export async function observeCustodyAuthorityBalance({store,generation,connection,authority,minContextSlot=0}){
 const context=resolveCustodyNativeContext({store,generation,connection});if(!context.generation)assert(Object.keys(await readDevnetGenerationMarker(store)).length===0,'Marked custody store requires its actual generation admission.');const read=await context.connection.getBalanceAndContext(key(authority),{commitment:'finalized',minContextSlot});
 assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=minContextSlot&&Number.isSafeInteger(read.value)&&read.value>=0,'Actual contextual custody balance required.');
 const cap=Object.freeze({});balances.set(cap,{identity:context.identity,data:freeze({authority,slot:read.context.slot,lamports:String(read.value)})});return cap;
}
export function requireCustodyNativeBalance(value,{store,authority}={}){const saved=balances.get(value);assert(saved&&saved.identity===requirePostgresStoreIdentity(store)&&saved.data.authority===authority,'Actual owned native custody balance required.');return structuredClone(saved.data);}
export function requireCustodyNativeQuote(value,{store,requestHash,messageHash}={}){
 const saved=quotes.get(value);assert(saved&&saved.identity===requirePostgresStoreIdentity(store),'Actual owned native custody quote required.');if(requestHash)assert.equal(saved.data.requestHash,requestHash);if(messageHash)assert.equal(saved.data.messageHash,messageHash);return structuredClone(saved.data);
}
function requestSchema(r){
 pairedClaimExact(r,['version','generationId','generationIdentityDigest','genesisHash','authority','family','intentId','intentHash','phase','resourceKey','sources','receivingWallets','adapter','transactionBase64']);
 assert(r.version===1&&/^[a-zA-Z0-9_-]{1,96}$/.test(r.generationId)&&/^[a-f0-9]{64}$/.test(r.generationIdentityDigest)&&/^[a-f0-9]{64}$/.test(r.intentHash));
 assert(typeof r.intentId==='string'&&r.intentId.length>0&&r.intentId.length<=300&&typeof r.resourceKey==='string'&&r.resourceKey.length<=600);assert.equal(String(key(r.authority)),r.authority);
 assert(Array.isArray(r.sources)&&r.sources.length===1);
 if(r.adapter?.kind==='trade-referral-claim-v1'){
  pairedClaimExact(r.sources[0],['kind','quoteId','signature','sourceHash']);
  assert(r.family==='reward'&&r.phase==='trade-referral'&&r.sources[0].kind==='app-trade-fee'&&/^[a-f0-9]{64}$/.test(r.sources[0].sourceHash));return;
 }
 pairedClaimExact(r.sources[0],['kind','mint','sourceHash']);assert(['protected-v3-launch','protected-v3-launch-setup'].includes(r.sources[0].kind)&&/^[a-f0-9]{64}$/.test(r.sources[0].sourceHash));
 if(r.sources[0].kind==='protected-v3-launch-setup')assert(r.family==='reward'&&r.phase==='vault'&&r.adapter?.kind==='reward-vault-v1','Only the fixed reward vault may quote a private setup source.');
}
async function paired(context,request,wire){
 assert.equal(request.adapter.kind,'paired-phase-v1','Unsupported fixed custody native adapter.');pairedClaimExact(request.adapter,['kind','input']);
 const input=structuredClone(request.adapter.input);pairedClaimExact(input,['intent','phase','before']);const {intent,phase,before}=input,{intentHash,resourceKey}=requirePairedClaimIntent(intent);
 assert.equal(request.family,'paired');assert.equal(request.intentHash,intentHash);assert.equal(request.intentId,intentHash,'Custody alias must derive from immutable native intent, not caller labels.');assert.equal(request.phase,phase);assert.equal(request.resourceKey,resourceKey+':'+phase);
 for(const f of ['generationId','genesisHash','authority'])assert.equal(request[f],intent[f]);assert.equal(request.sources[0].mint,intent.mint);assert.deepEqual(request.receivingWallets,[intent.wallet]);
 const expected=buildPairedClaimTransaction(input);assert(wire.message.equals(expected.serializeMessage()),'Custody message differs from fixed canonical paired intent.');
 assert.deepEqual(wire.requiredSigners,expected.compileMessage().accountKeys.slice(0,expected.compileMessage().header.numRequiredSignatures).map(String));
 assert(!wire.signatures.some(s=>s.publicKey===intent.authority),'Authority original must be reserved before signing.');
 assert(phase!=='funding'||wire.signatures.some(s=>s.publicKey===intent.wallet),'Exact wallet contribution required before authority reservation.');
 if(context.generation){
  assert.equal(request.generationId,context.binding.generationId);assert.equal(request.generationIdentityDigest,context.binding.generationIdentityDigest);
  assert.equal(intent.programId,context.policy.generation.deployment.programId);assert.equal(intent.programDataSha256,context.policy.generation.deployment.programDataSha256);assert.equal(intent.authority,context.policy.generation.deployment.authority);
  await context.generation.assertReleaseCurrent();const native=await context.generation.inspectSource({source:{kind:'protected-v3-launch',mint:intent.mint}}),scope=requireDevnetGenerationSourceIdentity(native);
  assert(scope.generation===context.generation&&scope.sourceHash===request.sources[0].sourceHash,'Custody native managed-source scope differs.');
 }
 const connection=context.connection,addresses=Object.keys(before.accounts),read=await connection.getMultipleAccountsInfoAndContext(addresses.map(key),{commitment:'finalized',minContextSlot:before.slot});
 assert(Number.isSafeInteger(read.context?.slot)&&read.context.slot>=before.slot&&read.value?.length===addresses.length);
 const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;
 const fresh={...structuredClone(before),slot:read.context.slot,accounts:Object.fromEntries(addresses.map((a,n)=>[a,snapshot(read.value[n])]))};requirePairedClaimBefore({intent,phase,before:fresh});
 const fee=await connection.getFeeForMessage(expected.compileMessage(),{commitment:'finalized',minContextSlot:read.context.slot});assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=read.context.slot&&Number.isSafeInteger(fee.value)&&fee.value>0&&String(fee.value)===before.networkFeeLamports,'Actual paired network fee differs.');
 const [valid,height]=await Promise.all([connection.isBlockhashValid(before.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),connection.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot})]);assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&Number.isSafeInteger(height)&&height<=before.lastValidBlockHeight,'Exact custody lifetime unavailable.');
 if(wire.signatures[0]?.publicKey===wire.requiredSigners[0]){const status=await connection.getSignatureStatuses([wire.signatures[0].signature],{searchTransactionHistory:true});assert(status?.value?.length===1&&status.value[0]===null&&Number.isSafeInteger(status.context?.slot)&&status.context.slot>=fee.context.slot,'Known original must reconcile without another signer.');}
 for(const rent of before.rentExempt){const actual=await connection.getMinimumBalanceForRentExemption(rent.space,'finalized');assert(Number.isSafeInteger(actual)&&String(actual)===rent.lamports,'Actual native rent quote differs.');}
 const source=await verifyPairedClaimSourceEvidence({connection,intent,before});assert(source&&source.intentHash===intentHash&&source.sourceMembershipHash===custodyHash(intent.sourceMembership),'Actual native paired source allocation required.');
 const quote=quotePairedClaimCosts(input),actual=quotePairedClaimCosts({...input,before:fresh});assert(BigInt(actual.maximumAuthorityDebitLamports)<=BigInt(quote.maximumAuthorityDebitLamports)&&BigInt(actual.maximumWalletDebitLamports)<=BigInt(quote.maximumWalletDebitLamports));
 const x=before.pairedX?.context,economicAliases=phase==='automation'?[`paired-initialize:v1:${intent.programId}:${intent.automationAddress}`]:phase==='vault'?[`reward-initialize:v1:${intent.programId}:${intent.addresses.rewardVault}`]:phase==='funding'?[`paired-withdrawal:v1:${intent.programId}:${intent.addresses.withdrawal}`]:['reserve','cycle'].includes(phase)?[`reward-initialize:v1:${intent.programId}:${x.addresses[phase]}`]:phase==='payout'?[`reward-payment:v1:${intent.programId}:${x.addresses.cycle}:0:${intent.wallet}:${intent.amountUnits}`]:[];
 return{quote,source,economicAliases,minimumSlot:Math.max(fee.context.slot,source.accountContextSlot,valid.context.slot),policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null}};
}
export async function verifyCustodyNativeQuote(options){
 try{
  const context=resolveCustodyNativeContext(options);if(!context.generation)assert(Object.keys(await readDevnetGenerationMarker(options.store)).length===0,'Marked custody store requires its actual generation admission.');const request=structuredClone(options.request);requestSchema(request);const wire=decodeCustodyWire(request.transactionBase64);
  const native=request.adapter.kind==='v3-direct-disbursement-sol'?await verifyCustodyDirectQuote({context,request,wire}):request.adapter.kind==='trade-referral-claim-v1'?await verifyTradeClaimQuote({context,request,wire}):request.adapter.kind==='v3-mint-automation'?await verifyCustodyMintAutomationQuote({context,request,wire}):request.adapter.kind==='pump-curve-sol-collection'?await verifyCustodyPumpCollectionQuote({context,request,wire}):request.adapter.kind==='v3-settlement-sol'?await verifyCustodyV3SettlementQuote({context,request,wire}):request.sources[0].kind==='protected-v3-launch-setup'?await verifyCustodyLaunchSetupQuote({context,request,wire}):request.adapter.kind==='paired-phase-v1'?await paired(context,request,wire):request.adapter.kind==='developer-release-v1'?await verifyCustodyDeveloperQuote({context,request,wire}):request.adapter.kind==='v3-reward-funding-sol'?await verifyCustodyV3FundingQuote({context,request,wire}):request.adapter.kind==='agency-buyback-v1'?await verifyCustodyAgencyQuote({context,request,wire}):['community-approval-v1','community-open-v1','community-delivery-v1','community-close-v1'].includes(request.adapter.kind)?await verifyCustodyCommunityQuote({context,request,wire}):await verifyCustodyRewardQuote({context,request,wire});
  if(!native)return null;
  const retainedArchives=native.requiredArchiveAliases?await requireCustodyRetainedArchives({store:options.store,request,economicAliases:native.requiredArchiveAliases}):[];
  const payerLiabilities=custodyQuotePayers({authority:request.authority,native}),payerBalances=await Promise.all(payerLiabilities.map(async p=>{const balance=await observeCustodyAuthorityBalance({...context,authority:p.payer,minContextSlot:Math.max(native.minimumSlot,...retainedArchives.map(a=>a.transactionSlot))});return requireCustodyNativeBalance(balance,{store:options.store,authority:p.payer});})),observed=payerBalances.find(p=>p.authority===request.authority)
    ??requireCustodyNativeBalance(await observeCustodyAuthorityBalance({...context,authority:request.authority,minContextSlot:native.minimumSlot}),{store:options.store,authority:request.authority});
  const requestHash=custodyHash(request),{intentId,...economic}=request;
  const data={version:1,requestHash,economicHash:custodyHash(economic),messageHash:wire.messageHash,messageBase64:wire.message.toString('base64'),requiredSigners:wire.requiredSigners,walletContributions:wire.signatures,
   maximumAuthorityDebitLamports:native.quote.maximumAuthorityDebitLamports,maximumWalletDebitLamports:native.quote.maximumWalletDebitLamports,quote:native.quote,nativeSource:native.source,balance:observed,payerLiabilities,payerBalances,policy:native.policy,
   ...(native.additionalCustodyPayers?{additionalCustodyPayers:native.additionalCustodyPayers}:{}),...(native.economicAliases?{economicAliases:native.economicAliases}:{}),...(native.resolvedAccountKeys?{resolvedAccountKeys:native.resolvedAccountKeys}:{}),...(retainedArchives.length?{retainedArchives}:{}),activeGeneration:context.generation!==null,financialAdmission:false};
  const cap=Object.freeze({});quotes.set(cap,{identity:context.identity,data:freeze(data)});return cap;
 }catch{return null;}
}
