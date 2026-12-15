import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {Keypair,TransactionMessage,VersionedTransaction,TransactionInstruction,SystemProgram} from '@solana/web3.js';
import {launchPolicyStatement,canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {decodeCustodyWire,custodyHash} from '../server/custody-native-costs.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {promotionLaunchConsentMaterial,promotionLaunchSendMarker} from '../server/custody-launch-promotion-consent.mjs';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import * as api from '../server/custody-launch-wallet.mjs';
const [creator,mint,authority,other]=[25,26,27,28].map(n=>Keypair.fromSeed(new Uint8Array(32).fill(n)));
function wire(signers=[],accounts=[mint],nonce=0){
 const instruction=new TransactionInstruction({programId:SystemProgram.programId,keys:[...accounts.map(k=>({pubkey:k.publicKey,isSigner:true,isWritable:false})),{pubkey:authority.publicKey,isSigner:false,isWritable:false}],data:Buffer.from([nonce])});
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:creator.publicKey,recentBlockhash:String(other.publicKey),instructions:[instruction]}).compileToV0Message());
 if(signers.length)tx.sign(signers);return Buffer.from(tx.serialize()).toString('base64');
}
const pins={creator:String(creator.publicKey),mint:String(mint.publicKey),authority:String(authority.publicKey),transactionBase64:wire()};

test('promotion wallet contributions require exactly creator and mint on the unchanged two-signer original',()=>{
 assert.equal(typeof api.verifyPromotionLaunchWalletContributions,'function');
 const signed=wire([creator,mint]),facts=api.verifyPromotionLaunchWalletContributions(pins,signed);
 assert.equal(facts.messageHash,decodeCustodyWire(pins.transactionBase64).messageHash);assert.equal(facts.financialAdmission,false);
 for(const changed of [wire(),wire([creator]),wire([mint]),wire([creator,mint],[mint],1),wire([creator,mint,authority],[mint,authority])])assert.throws(()=>api.verifyPromotionLaunchWalletContributions(pins,changed));
 assert.throws(()=>api.verifyLaunchWalletContributions(pins,signed));
 const tampered=Buffer.from(signed,'base64');tampered[1]^=1;assert.throws(()=>api.verifyPromotionLaunchWalletContributions(pins,tampered.toString('base64')));
 for(const patch of [{creator:pins.mint,mint:pins.creator},{authority:pins.mint},{transactionBase64:signed}])assert.throws(()=>api.verifyPromotionLaunchWalletContributions({...pins,...patch},signed));
});

test('promotion wallet named factory rejects caller modes callbacks and copied owners before dependency getters',()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchWallet,'function');
 for(const factory of [api.createCustodyLaunchWallet,api.createCustodyPromotionLaunchWallet]){
  let reads=0;for(const field of ['promotion','mode','verifier','transport','repository']){
   const options={custodyResident:{}};Object.defineProperty(options,field,{enumerable:true,get(){reads++;throw Error('CALLER DEPENDENCY');}});
   assert.throws(()=>factory(options),/exact|field/i);
  }assert.equal(reads,0);assert.throws(()=>factory({custodyResident:{}}),/actual|custody/i);
 }
});

test('promotion wallet archive refuses unowned stores and copied archive labels',async()=>{
 assert.equal(typeof api.requirePromotionLaunchArchive,'function');
 await assert.rejects(api.requirePromotionLaunchArchive({store:{},binding:{},setup:{mint:pins.mint}}),/actual|owned|factory|store/i);
 assert.throws(()=>api.requireLaunchWalletMutation(()=>({kind:'promotion-v3-launch-send',launchMode:'paid-promotion'})),/actual/i);
});

async function archiveFixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options),unsigned=Buffer.from(built.transaction.serialize()).toString('base64');
 built.transaction.sign([f.payer,f.mint]);const signed=Buffer.from(built.transaction.serialize()).toString('base64');
 const binding={generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:f.pins.genesisHash,authority:f.pins.authority,programId:f.pins.programId,programDataSha256:f.pins.programDataSha256};
 const request={mint:String(f.mint.publicKey),preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,
  transactionBase64:unsigned,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 const resolved=built.transaction.message.resolveAddressTableLookups([f.state.table]);
 const material={version:1,kind:'protected-v3-launch-wallet',launchMode:'paid-promotion',binding,request,metadataStatementHash:'b'.repeat(64),messageHash:decodeCustodyWire(unsigned).messageHash,
  walletSigners:[String(f.payer.publicKey),request.mint],economics:{creatorDebitLamports:String(BigInt(f.options.quote.amountLamports)+6000n),networkFeeLamports:'5000',treasuryCreditLamports:f.options.quote.amountLamports},
  resolved:{writable:resolved.writable.map(String),readonly:resolved.readonly.map(String)}};
 const row={...material,preparationId:custodyHash(material),createdAt:'2020-01-01T00:00:00.000Z'},facts=api.verifyPromotionLaunchWalletContributions({creator:row.walletSigners[0],mint:request.mint,authority:binding.authority,transactionBase64:unsigned},signed);
 const partial={version:1,preparationId:row.preparationId,publicKey:row.walletSigners[0],mint:request.mint,walletTransactionBase64:signed,...facts};
 const alias=custodyHash({kind:row.kind,binding,mint:request.mint}),snapshot={row,aliases:[{key:alias,preparationId:row.preparationId}],partials:[partial]};
 const registration=structuredClone(request.registration);registration.signature=registration.pumpFeeRoute.transaction=facts.creatorSignature;
 registration.policyStatement=launchPolicyStatement(registration);registration.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(registration.policyStatement),f.payer.secretKey));
 const setup={mint:request.mint,creator:row.walletSigners[0],preparationId:request.preparationId,metadataStatementHash:row.metadataStatementHash,
  canonicalPolicy:canonicalLaunchPolicy(registration),native:{signature:facts.creatorSignature},registration};
 const reserve=launchReserveInstructions({mint:f.mint.publicKey,payer:f.payer.publicKey,programId:binding.programId,authority:binding.authority,reserveTokens:Number(built.reserveTokens),decimals:6}),now=Date.now();
 const review={version:1,kind:'paid-promotion-protected-launch-creator-consent',mint:request.mint,creator:row.walletSigners[0],preparationId:request.preparationId,messageHash:row.messageHash,wireHash:partial.wireHash,
  signature:partial.creatorSignature,metadataStatementHash:row.metadataStatementHash,launchPolicyHash:custodyHash(setup.canonicalPolicy),policyStatement:registration.policyStatement,canonicalPolicy:setup.canonicalPolicy,serviceQuoteId:request.serviceQuoteId,promotionQuoteId:request.promotionQuoteId,
  reserveTokens:built.reserveTokens,reserveBaseUnits:String(reserve.amount),reserveVault:String(reserve.vault),reserveDestination:String(reserve.destination),nativeSlot:1000,
  promotionBurnBaseUnits:f.options.nativeQuote.burnBaseUnits,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:f.options.nativeQuote.tokenDecimals,fundedMint:f.policy.fundedMint,payerTokenAccount:String(f.richAta),reviewExpiresAt:now+10000,
  platformEconomicsApproved:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
 const consent={...promotionLaunchConsentMaterial({row,partial,facts:review,policySignature:registration.policySignature}),createdAt:new Date(now).toISOString()},send={...promotionLaunchSendMarker(row,partial),consentId:consent.preparationId,maximumAuthorityDebitLamports:'1'};
 const keys=[...built.transaction.message.staticAccountKeys.map(String),...row.resolved.writable,...row.resolved.readonly],treasury=keys.indexOf(f.options.quote.recipient);
 const preBalances=keys.map(()=>2000000);preBalances[0]=10000000000;const postBalances=[...preBalances];
 postBalances[0]-=Number(row.economics.creatorDebitLamports);postBalances[treasury]+=Number(row.economics.treasuryCreditLamports);postBalances[keys.indexOf(request.mint)]+=1000;
 const transaction={transaction:{message:built.transaction.message,signatures:[facts.creatorSignature,facts.mintSignature]},meta:{err:null,fee:5000,preBalances,postBalances,loadedAddresses:resolved}};
 // Isolated recording-repository adapter tests the actual archive validator over
 // actual SDK packets/signatures. This cannot establish owned SQL provenance or
 // native bank acceptance. No test hook is exported by the production module.
 const moduleURL=new URL('../server/custody-launch-wallet.mjs?archive-recording-test='+crypto.randomUUID(),import.meta.url).href;
 const shim='data:text/javascript,'+encodeURIComponent(`const receipts=new WeakMap();let consent=${JSON.stringify(consent)},send=${JSON.stringify(send)};export const store={},repository={async read(scope){let value;if(JSON.stringify(scope)===JSON.stringify({preparationId:${JSON.stringify(alias)},aliasKeys:[${JSON.stringify(alias)}]}))value=current;else if(scope.preparationId===${JSON.stringify(consent.preparationId)})value={row:consent,aliases:[],partials:[]};else if(scope.preparationId===${JSON.stringify(send.preparationId)})value={row:send,aliases:[],partials:[]};else throw Error('Wrong alias');const receipt={};receipts.set(receipt,structuredClone(value));return{receipt};}};let current;export function setSnapshot(value){current=structuredClone(value);}export function setConsent(value){consent=structuredClone(value);}export function setSend(value){send=structuredClone(value);}export function requireOwnedCustodyPreparationRepository(value){if(value!==store)throw Error('Owned recording store required');return repository;}export function requireCustodyPreparationCommit(receipt,repo){if(repo!==repository||!receipts.has(receipt))throw Error('Actual recording receipt required');return receipts.get(receipt);}`);
 const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===moduleURL&&['./postgres-store.mjs','./postgres/custody-preparations.mjs'].includes(specifier))return{url:shim,shortCircuit:true};return next(specifier,context);}});
 let archive,adapter;try{archive=await import(moduleURL);adapter=await import(shim);}finally{hook.deregister();}
 adapter.setSnapshot(snapshot);return{...f,archive,adapter,snapshot,consent,send,scope:{store:adapter.store,binding,setup,transaction}};
}

test('promotion archive binds the sealed common alias both signatures original quotes and registration without fresh repricing',async t=>{
 const f=await archiveFixture(t),result=await f.archive.requirePromotionLaunchArchive(f.scope);
 assert.deepEqual(result,{row:f.snapshot.row,partial:f.snapshot.partials[0]});result.row.request.promotionQuoteId='changed';
 assert.equal((await f.archive.requirePromotionLaunchArchive(f.scope)).row.request.promotionQuoteId,f.options.promotionQuote.id);
 await assert.rejects(f.archive.requireStandardLaunchArchive(f.scope),/mode|archive/i);
 const standard=structuredClone(f.snapshot);delete standard.row.launchMode;f.adapter.setSnapshot(standard);
 await assert.rejects(f.archive.requirePromotionLaunchArchive(f.scope),/mode|archive/i);
});

test('promotion archive refuses cross-original aliases digest partial quote and setup substitutions',async t=>{
 const f=await archiveFixture(t);
 for(const fault of ['alias','digest','partial','quote','setup']){
  const snapshot=structuredClone(f.snapshot),scope={...f.scope,setup:structuredClone(f.scope.setup)};
  if(fault==='alias')snapshot.aliases[0].preparationId='f'.repeat(64);
  if(fault==='digest')snapshot.row.metadataStatementHash='f'.repeat(64);
  if(fault==='partial')snapshot.partials[0].mintSignature=snapshot.partials[0].creatorSignature;
  if(fault==='quote')scope.setup.canonicalPolicy.promotion.quoteId='another-original';
  if(fault==='setup')scope.setup.registration.creatorLaunchBurn.amountTokens++;
  f.adapter.setSnapshot(snapshot);await assert.rejects(f.archive.requirePromotionLaunchArchive(scope));
 }
});

test('promotion archive requires exact native wire lookups signatures treasury authority and full account conservation',async t=>{
 const f=await archiveFixture(t);
 for(const fault of ['wire','lookups','signatures','treasury','authority','conservation']){
  const native=f.scope.transaction;
  const tx={transaction:{...native.transaction,signatures:[...native.transaction.signatures]},meta:{...native.meta,preBalances:[...native.meta.preBalances],postBalances:[...native.meta.postBalances],
   loadedAddresses:{writable:[...native.meta.loadedAddresses.writable],readonly:[...native.meta.loadedAddresses.readonly]}}};
  if(fault==='wire')tx.transaction.message=decodeCustodyWire(wire([creator,mint])).transaction.message;
  if(fault==='lookups')tx.meta.loadedAddresses.readonly=[];
  if(fault==='signatures')tx.transaction.signatures[1]=tx.transaction.signatures[0];
  const row=f.snapshot.row,keys=[...f.scope.transaction.transaction.message.staticAccountKeys.map(String),...row.resolved.writable,...row.resolved.readonly];
  if(fault==='treasury')tx.meta.postBalances[keys.indexOf(f.options.quote.recipient)]--;
  if(fault==='authority')tx.meta.postBalances[keys.indexOf(f.scope.binding.authority)]--;
  if(fault==='conservation')tx.meta.postBalances[keys.indexOf(row.request.mint)]++;
  await assert.rejects(f.archive.requirePromotionLaunchArchive({...f.scope,transaction:tx}));
 }
});

test('promotion archive requires saved consent before the immutable send marker and rejects setup signature replacement',async t=>{
 const f=await archiveFixture(t),proof=await f.archive.requirePromotionLaunchConsent(f.scope);assert.equal(proof.consentId,f.consent.preparationId);
 for(const fault of ['missing-consent','missing-send','legacy-send','wrong-send-consent','setup-signature']){
  f.adapter.setConsent(f.consent);f.adapter.setSend(f.send);const setup=structuredClone(f.scope.setup);
  if(fault==='missing-consent')f.adapter.setConsent(null);if(fault==='missing-send')f.adapter.setSend(null);
  if(fault==='legacy-send'){const send={...f.send};delete send.consentId;f.adapter.setSend(send);}
  if(fault==='wrong-send-consent')f.adapter.setSend({...f.send,consentId:'f'.repeat(64)});
  if(fault==='setup-signature')setup.registration.policySignature=bs58.encode(new Uint8Array(64).fill(4));
  await assert.rejects(f.archive.requirePromotionLaunchArchive({...f.scope,setup}),/consent|legacy|setup/i);
 }
});
