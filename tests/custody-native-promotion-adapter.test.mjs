import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair,PublicKey,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {buildAgencyPromotionV3Instruction,deriveAgencyPolicyV3,deriveAgencyVaultsV3,agencyDiscriminator,agencyProtocolUnits,agencyProtocolSplit,agencyCategoryTargets,agencyAgentTargets,decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {directedGrossUnits} from '../mint-router-v3.js';
import {encodeAgencyRules} from '../agency-rules-v3.js';
import {DEFAULT_AGENCY_RULES} from '../config/agency-rules.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {devnetGenerationDigest as hash} from '../server/devnet-generation-policy.mjs';
const api=await import('../server/custody-native-promotion-adapter.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('native promotion adapter rejects public amount provider ACK and caller loader fields without executing them',async()=>{
 assert.equal(typeof api.prepareCustodyPromotionRequest,'function');let reads=0;
 for(const field of ['amount','recipient','postId','provider','fetch','price','lookupAddress']){
  const options={context:{},intentId:'a'.repeat(64)};Object.defineProperty(options,field,{enumerable:true,get(){reads++;throw Error('INJECTED');}});
  await assert.rejects(api.prepareCustodyPromotionRequest(options),/exact|fields/i);
 }assert.equal(reads,0);
});

test('native promotion adapter requires actual owner before quote or terminal request fields',async()=>{
 assert.equal(typeof api.verifyCustodyPromotionQuote,'function');assert.equal(typeof api.verifyCustodyPromotionTerminal,'function');let reads=0;
 const request={};Object.defineProperty(request,'adapter',{get(){reads++;throw Error('CALLER REQUEST');}});
 await assert.rejects(api.verifyCustodyPromotionQuote({context:{},request,wire:{}}),/actual|private|context|exact/i);
 await assert.rejects(api.verifyCustodyPromotionTerminal({context:{},descriptor:request}),/actual|private|context|exact/i);assert.equal(reads,0);
});

async function logical(t,{selfRecipient=false}={}){
 // Actual SDK construction/signatures and agency account/receipt codecs.
 // Loader-owned owners, source/repository receipts and program/RPC observations
 // are logical: these tests do not qualify bank, PostgreSQL or X provenance.
 const signer=Keypair.generate(),programId=String(Keypair.generate().publicKey),mint=String(Keypair.generate().publicKey),creator=String(Keypair.generate().publicKey),authority=String(signer.publicKey),recipient=selfRecipient?authority:String(Keypair.generate().publicKey),blockhash=String(Keypair.generate().publicKey),rules=structuredClone(DEFAULT_AGENCY_RULES),programDataSha256='a'.repeat(64),binding={generationId:'logical-native-promotion',generationIdentityDigest:'b'.repeat(64),genesisHash:SOLANA_GENESIS.devnet,programId,programDataSha256,authority,runtimeReleaseDigest:'c'.repeat(64)},split=agencyProtocolSplit(),policyTerms={creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0},selectedAgents=['x-promotion','buyback-100k','buyback-300k'];
 const paid=agencyCategoryTargets('3000000'),targets=agencyAgentTargets(paid[7],7),amount=String(targets[0]),createdAt=new Date(Date.now()-10000).toISOString(),postedAt=Math.floor(Date.parse(createdAt)/1000)+1,event={text:'Logical exact promotion',id:`agency:${mint}:0:0`};
 const intent={version:1,kind:'agency-promotion-billing-intent-v1',preparationId:'d'.repeat(64),binding,mint,sourceHash:'e'.repeat(64),promotionReceiptHash:'f'.repeat(64),sequence:0,amountLamports:amount,promotionRecipient:recipient,agencyRevision:'1',event,createdAt,fundingBefore:{agentSpent:'0',lastPromotionAt:'0'}},delivery={postId:'123',deliveryHash:'1'.repeat(64),delivery:{id:'123',verified:true,text:event.text,createdAt:new Date(postedAt*1000).toISOString()}},built=buildAgencyPromotionV3Instruction({programId,mint,authority,promotionRecipient:recipient,postId:'123',deliveryHash:Buffer.from(delivery.deliveryHash,'hex'),sequence:0,amount,postedAt});
 const data=Buffer.alloc(663);agencyDiscriminator('MintAgencyPolicyV3').copy(data);new PublicKey(mint).toBuffer().copy(data,8);new PublicKey(creator).toBuffer().copy(data,40);new PublicKey(authority).toBuffer().copy(data,72);agencyProtocolUnits().forEach((v,n)=>data.writeUInt32LE(v,104+n*4));data.writeBigUInt64LE(3000000n,132);paid.forEach((v,n)=>data.writeBigUInt64LE(v,140+n*8));directedGrossUnits(policyTerms).forEach((v,n)=>data.writeUInt32LE(v,268+n*4));data[304]=7;new PublicKey(recipient).toBuffer().copy(data,342);data.writeBigUInt64LE(1n,374);data[382]=deriveAgencyPolicyV3(programId,mint).bump;encodeAgencyRules(rules).copy(data,623);
 const account=bytes=>({owner:new PublicKey(programId),executable:false,lamports:5000,data:bytes}),system=lamports=>({owner:SystemProgram.programId,executable:false,lamports,data:Buffer.alloc(0)}),policyAccount=account(data),vault=String(deriveAgencyVaultsV3(programId,mint)[7]);
 const source={descriptor:{promotion:{promotionReceiptHash:intent.promotionReceiptHash}},terms:{creator,split,policy:policyTerms,promotionAgency:{revision:'1',promotionRecipient:recipient,rules,selectedAgents}}};
 const state={valid:true,source,intent,delivery,receipt:null,policyAccount,tx:null,providerFailure:false,sourceReads:0,recoveryReads:0};
 const currentFunding=()=>{const p=decodeAgencyPolicyV3(policyAccount,{programId,mint,creator,initialAuthority:authority,protocolUnits:agencyProtocolUnits(),shares:policyTerms,selectedAgents,credited:state.credits});return{slot:100,promotionSequence:p.promotionSequence,policyFingerprint:hash(data),proofs:[],agentSpent:String(p.agentSpent[0]),withdrawnLamports:String(p.withdrawnLamports[7]),paidLamports:String(p.paidLamports[7]),agentCeiling:String(p.agentTargets[0]),lastPromotionAt:String(p.lastPromotionAt),rules:p.rules,vault};};
 const connection={getLatestBlockhashAndContext:async()=>({context:{slot:101},value:{blockhash,lastValidBlockHeight:500}}),getMinimumBalanceForRentExemption:async size=>size===140?1000:100,getMultipleAccountsInfoAndContext:async addresses=>({context:{slot:state.tx?111:102},value:addresses.map(a=>String(a)===String(built.policy.address)?policyAccount:String(a)===String(built.receipt)?state.receipt:String(a)===vault?system(1000000):String(a)===recipient?system(1000000):null)}),isBlockhashValid:async()=>({context:{slot:103},value:true}),getBlockHeight:async()=>400,getTransaction:async()=>state.tx,getSignatureStatuses:async()=>({context:{slot:111},value:[{confirmationStatus:'finalized',err:null,slot:110}]})},store={},identity={},policy={generation:{...binding,deployment:{programId,programDataSha256,authority}}},generation={assertStoreBindings(){assert(state.valid);},assertReleaseCurrent:async()=>{assert(state.valid);},publicDescriptor:()=>({generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest})},primary={store,connection,policy},context={store,connection,identity,policy,generation,binding:generation.publicDescriptor()};
 const controlURL='data:text/javascript,'+encodeURIComponent('export const s={};')+'#'+crypto.randomUUID(),s=(await import(controlURL)).s;Object.assign(s,{state,primary,context,store,identity,policy,generation,currentFunding});
 const shim='data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import {s} from ${JSON.stringify(controlURL)};const caps=new WeakMap(),receipts=new WeakMap();
 export function requireDevnetGenerationAdmission(v){assert(s.state.valid&&v===s.generation,'Actual private generation');return{context:s.primary,store:s.store,policy:s.policy};}
 export function requireDevnetGenerationRegistryContext(v){assert(v===s.primary);return v;}export function requirePostgresStoreIdentity(v){assert(v===s.store);return s.identity;}
 const repo={async read({preparationId}){assert(preparationId===s.state.intent.preparationId);const receipt={},value={row:structuredClone(s.state.intent)};receipts.set(receipt,value);return{...value,receipt};}};export function requireOwnedCustodyPreparationRepository(v){assert(v===s.store);return repo;}export function requireCustodyPreparationCommit(r,p){assert(p===repo&&receipts.has(r));return receipts.get(r);}
 function capFor(context,intentId,recoveryOnly){assert(context===s.context&&intentId===s.state.intent.preparationId);const cap={};caps.set(cap,{intent:structuredClone(s.state.intent),delivery:structuredClone(s.state.delivery),source:structuredClone(s.state.source),funding:s.currentFunding(),recoveryOnly:s.state.swapPurpose?!recoveryOnly:recoveryOnly});return cap;}
 export async function loadCustodyPromotionBillingSource({context,intentId}){s.state.sourceReads++;if(s.state.providerFailure)throw Error('Logical provider unavailable; retain original');return capFor(context,intentId,false);}
 export async function recoverCustodyPromotionBillingSource({context,intentId}){s.state.recoveryReads++;return capFor(context,intentId,true);}
 export function requireCustodyPromotionBillingSource(cap,pins){assert(caps.has(cap)&&pins.context===s.context&&pins.intentId===s.state.intent.preparationId&&pins.mint===s.state.intent.mint&&pins.sourceHash===s.state.intent.sourceHash);return caps.get(cap);}
 export async function finalizedRewardProgramContext(){return{programDataContextSlot:101};}export async function finalizedMessageFee(){return{context:{slot:102},value:5000};}
 `),target=new URL('../server/custody-native-promotion-adapter.mjs?logical='+crypto.randomUUID(),import.meta.url).href,replacements=new Set(['./devnet-generation-admission.mjs','./devnet-generation-registry.mjs','./postgres-store.mjs','./postgres/custody-preparations.mjs','./custody-promotion-billing-source.mjs','./reward-expiry-attempt.mjs','./finalized-message-fee.mjs']);
 const codec='data:text/javascript,'+encodeURIComponent(`import {s} from ${JSON.stringify(controlURL)};export * from ${JSON.stringify(new URL('../agency-mint-router-v3.js',import.meta.url).href)};export async function readSolCreditLamportsV3(){return s.state.credits||Array(8).fill(0n);}`);const hook=registerHooks({resolve(specifier,c,next){if(c.parentURL===target&&specifier==='../agency-mint-router-v3.js')return{url:codec,shortCircuit:true};return c.parentURL===target&&replacements.has(specifier)?{url:shim,shortCircuit:true}:next(specifier,c);}});t.after(()=>hook.deregister());const module=await import(target);
 const decode=base64=>{const transaction=VersionedTransaction.deserialize(Buffer.from(base64,'base64'));return{transaction,message:Buffer.from(transaction.message.serialize()),requiredSigners:transaction.message.staticAccountKeys.slice(0,transaction.message.header.numRequiredSignatures).map(String),signatures:[]};};
 async function quoted(){const {request}=await module.prepareCustodyPromotionRequest({context,intentId:intent.preparationId}),wire=decode(request.transactionBase64),quote=await module.verifyCustodyPromotionQuote({context,request,wire});return{request,wire,quote};}
 async function accepted(){const q=await quoted(),wire=q.wire.transaction;wire.sign([signer]);const signature=bs58.encode(wire.signatures[0]),keys=wire.message.staticAccountKeys.map(String),balances=keys.map(()=>1000000),post=[...balances],pi=keys.indexOf(String(built.receipt)),vi=keys.indexOf(vault),ri=keys.indexOf(recipient);balances[pi]=0;post[pi]=1000;post[0]-=6000;post[vi]-=Number(amount);post[ri]+=Number(amount);const receipt=Buffer.alloc(140);agencyDiscriminator('AgencyPromotionV3').copy(receipt);new PublicKey(mint).toBuffer().copy(receipt,8);receipt.writeBigUInt64LE(123n,40);Buffer.from(delivery.deliveryHash,'hex').copy(receipt,48);receipt.writeUInt32LE(0,80);new PublicKey(recipient).toBuffer().copy(receipt,84);receipt.writeBigUInt64LE(BigInt(amount),116);receipt.writeBigInt64LE(BigInt(postedAt),124);receipt.writeBigInt64LE(BigInt(postedAt+1),132);state.receipt={...account(receipt),lamports:1000};data.writeBigUInt64LE(BigInt(amount),305);data.writeBigUInt64LE(BigInt(amount),260);data.writeBigInt64LE(BigInt(postedAt),330);data.writeUInt32LE(1,338);state.tx={slot:110,blockTime:postedAt+1,transaction:{message:wire.message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:balances,postBalances:post,preTokenBalances:[],postTokenBalances:[],loadedAddresses:{writable:[],readonly:[]}}};
  return{...q,descriptor:{request:q.request,quote:{quote:q.quote.quote,nativeSource:q.quote.source,messageHash:hash(q.wire.message),resolvedAccountKeys:q.quote.resolvedAccountKeys},original:{transactionBase64:Buffer.from(wire.serialize()).toString('base64'),signature}}};}
 return{module,state,context,intent,delivery,built,source,currentFunding,signer,decode,quoted,accepted,credit(){state.credits=[0n,0n,0n,0n,0n,0n,0n,3000n];data.writeBigUInt64LE(paid[7]+3000n,196);}};
}

test('logical native promotion preserves the existing single-instruction authority-only no-LUT ABI and full frozen allocation',async t=>{
 const f=await logical(t),q=await f.quoted(),message=q.wire.transaction.message;assert.equal(message.header.numRequiredSignatures,1);assert.equal(message.addressTableLookups.length,0);assert.equal(message.compiledInstructions.length,1);assert(Buffer.from(message.compiledInstructions[0].data).equals(f.built.instruction.data));assert.equal(q.quote.quote.maximumAuthorityDebitLamports,'6000');assert.equal(q.quote.quote.maximumWalletDebitLamports,'0');assert.equal(q.quote.policy.resourceMode,'exclusive');assert.equal(q.quote.source.intent.amountLamports,f.intent.amountLamports);assert.equal(Object.hasOwn(q.quote.policy,'agencyPriceBudget'),false);
});

test('logical native promotion refuses changed source recipient principal sequence and extra instruction',async t=>{
 for(const fault of ['source','recipient','principal','sequence','instruction']){const f=await logical(t),{request}=await f.module.prepareCustodyPromotionRequest({context:f.context,intentId:f.intent.preparationId});
  if(fault==='source')request.sources[0].sourceHash='9'.repeat(64);if(fault==='recipient')f.state.intent.promotionRecipient=String(Keypair.generate().publicKey);if(fault==='principal')f.state.intent.amountLamports='1';if(fault==='sequence')f.state.intent.sequence=1;
  if(fault==='instruction'){const old=f.decode(request.transactionBase64).transaction.message,instructions=TransactionMessage.decompile(old).instructions;instructions.push(SystemProgram.transfer({fromPubkey:f.signer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));request.transactionBase64=Buffer.from(new VersionedTransaction(new TransactionMessage({payerKey:f.signer.publicKey,recentBlockhash:old.recentBlockhash,instructions}).compileToV0Message()).serialize()).toString('base64');}
  await assert.rejects(f.module.verifyCustodyPromotionQuote({context:f.context,request,wire:f.decode(request.transactionBase64)}));
 }
});

test('logical native promotion terminal proves exact receipt and gross fee rent principal conservation with distinct or authority recipient',async t=>{
 for(const selfRecipient of [false,true]){const f=await logical(t,{selfRecipient}),{descriptor}=await f.accepted(),proof=await f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor});assert.equal(proof.outcome,'succeeded');assert.equal(proof.actualAuthorityDebitLamports,'6000');assert.equal(proof.nativeEvidence.amountLamports,f.intent.amountLamports);assert.equal(proof.nativeEvidence.recipientNetLamports,String(BigInt(f.intent.amountLamports)-(selfRecipient?6000n:0n)));assert.equal(proof.nativeEvidence.nativeLamportConservation,true);}
});

test('logical native promotion recovery refuses changed original receipt and hidden balance movement without replacement',async t=>{
 for(const fault of ['receipt','movement','original']){const f=await logical(t),{descriptor}=await f.accepted(),retained=structuredClone(descriptor.original);
  if(fault==='receipt')f.state.receipt.data[48]^=1;if(fault==='movement')f.state.tx.meta.postBalances[1]++;if(fault==='original')descriptor.original.signature=bs58.encode(Buffer.alloc(64,7));
  await assert.rejects(f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor}));if(fault!=='original')assert.deepEqual(descriptor.original,retained);
 }
});

test('logical native accepted promotion recovers retained receipt during provider outage without a new provider observation',async t=>{
 const f=await logical(t),{descriptor}=await f.accepted(),count=f.state.sourceReads;f.state.providerFailure=true;const proof=await f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor});assert.equal(proof.outcome,'succeeded');assert.equal(f.state.sourceReads,count);assert.equal(f.state.recoveryReads,1);
});

test('logical native promotion refuses recovery-only receipt substitution into a fresh quote and fresh receipt into terminal recovery',async t=>{
 const f=await logical(t),{descriptor}=await f.accepted();f.state.swapPurpose=true;await assert.rejects(f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor}),/purpose/i);
 await assert.rejects(f.module.prepareCustodyPromotionRequest({context:f.context,intentId:f.intent.preparationId}),/purpose/i);
});

test('logical actual663 native promotion keeps captured principal after later credit and recovers accepted original without provider',async t=>{
 const pending=await logical(t),amount=pending.intent.amountLamports;pending.credit();const quote=await pending.quoted();assert.equal(quote.quote.source.intent.amountLamports,amount);
 const f=await logical(t),{descriptor}=await f.accepted();f.credit();f.state.providerFailure=true;const reads=f.state.sourceReads,proof=await f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor});assert.equal(proof.nativeEvidence.amountLamports,f.intent.amountLamports);assert.equal(proof.actualAuthorityDebitLamports,'6000');assert.equal(f.state.sourceReads,reads);
});

test('logical native accepted promotion cannot prepare another wire for its consumed sequence',async t=>{
 const f=await logical(t);await f.accepted();await assert.rejects(f.module.prepareCustodyPromotionRequest({context:f.context,intentId:f.intent.preparationId}),/sequence|consumed|original/i);
});

test('logical native accepted promotion recovery uses historical receipt rent after a later donation with provider unavailable',async t=>{
 for(const selfRecipient of [false,true]){
  const f=await logical(t,{selfRecipient}),{descriptor}=await f.accepted(),original=structuredClone(descriptor.original),calls=f.state.sourceReads;f.state.providerFailure=true;f.state.receipt.lamports+=777;
  const proof=await f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor});assert.equal(proof.outcome,'succeeded');assert.equal(proof.nativeEvidence.authorityRentLamports,'1000');assert.equal(proof.actualAuthorityDebitLamports,'6000');assert.equal(proof.nativeEvidence.recipientNetLamports,String(BigInt(f.intent.amountLamports)-(selfRecipient?6000n:0n)));assert.equal(f.state.sourceReads,calls);assert.deepEqual(descriptor.original,original);
  f.state.receipt.lamports=999;await assert.rejects(f.module.verifyCustodyPromotionTerminal({context:f.context,descriptor}),/rent/i);
 }
});
