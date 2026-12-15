import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {custodyHash,decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {verifyPromotionLaunchWalletContributions} from '../server/custody-launch-wallet-contributions.mjs';
import {promotionLaunchConsentMaterial,promotionLaunchSendMarker} from '../server/custody-launch-promotion-consent.mjs';
import {formatPromotionPolicyConsent} from '../server/custody-launch-promotion-consent-public.mjs';
import {verifyPromotionBurnReceipt} from '../server/custody-launch-promotion-setup.mjs';

async function fixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options),unsigned=Buffer.from(built.transaction.serialize()).toString('base64');built.transaction.sign([f.payer,f.mint]);
 const signed=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(signed),binding={generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:f.pins.genesisHash,programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority},mint=String(f.mint.publicKey),creator=String(f.payer.publicKey);
 const loaded=built.transaction.message.resolveAddressTableLookups([f.state.table]),resolved={writable:loaded.writable.map(String),readonly:loaded.readonly.map(String)},keys=[...built.transaction.message.staticAccountKeys.map(String),...resolved.writable,...resolved.readonly];
 const amount=Number(f.options.quote.amountLamports),economics={creatorDebitLamports:String(amount+11000),networkFeeLamports:'10000',treasuryCreditLamports:String(amount)};
 const request={mint,preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,transactionBase64:unsigned,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 const material={version:1,kind:'protected-v3-launch-wallet',launchMode:'paid-promotion',binding,request,metadataStatementHash:'b'.repeat(64),messageHash:wire.messageHash,walletSigners:[creator,mint],economics,resolved};
 const row={...material,preparationId:custodyHash(material),createdAt:f.options.quote.createdAt},partial={version:1,preparationId:row.preparationId,publicKey:creator,mint,walletTransactionBase64:signed,...verifyPromotionLaunchWalletContributions({creator,mint,authority:binding.authority,transactionBase64:unsigned},signed)};
 const record=structuredClone(built.registration);record.signature=record.pumpFeeRoute.transaction=partial.creatorSignature;record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),f.payer.secretKey));
 const terms=canonicalLaunchPolicy(record),reserve=launchReserveInstructions({mint,payer:creator,programId:binding.programId,authority:binding.authority,reserveTokens:Number(built.reserveTokens),decimals:6});
 const facts={version:1,kind:'paid-promotion-protected-launch-creator-consent',mint,creator,preparationId:request.preparationId,messageHash:row.messageHash,wireHash:partial.wireHash,signature:partial.creatorSignature,metadataStatementHash:row.metadataStatementHash,launchPolicyHash:custodyHash(terms),policyStatement:record.policyStatement,canonicalPolicy:terms,serviceQuoteId:request.serviceQuoteId,promotionQuoteId:request.promotionQuoteId,
  reserveTokens:built.reserveTokens,reserveBaseUnits:String(reserve.amount),reserveVault:String(reserve.vault),reserveDestination:String(reserve.destination),nativeSlot:1000,promotionBurnBaseUnits:f.options.nativeQuote.burnBaseUnits,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:f.options.nativeQuote.tokenDecimals,fundedMint:f.policy.fundedMint,payerTokenAccount:String(f.richAta),reviewExpiresAt:Date.parse(f.options.promotionQuote.expiresAt)-30000,platformEconomicsApproved:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
 const consent={...promotionLaunchConsentMaterial({row,partial,facts,policySignature:record.policySignature}),createdAt:f.options.promotionQuote.createdAt},marker={...promotionLaunchSendMarker(row,partial),maximumAuthorityDebitLamports:'2000000',consentId:consent.preparationId};
 const pre=keys.map(()=>2000000),post=[...pre];pre[0]=post[0]=10000000000;post[0]-=amount+11000;post[keys.indexOf(f.options.quote.recipient)]+=amount;post[keys.indexOf(mint)]+=1000;
 const tokenIndex=keys.indexOf(String(f.richAta)),balance=n=>({accountIndex:tokenIndex,mint:String(f.fundedMint),owner:creator,programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount:String(n),decimals:6}}),burn=BigInt(f.options.nativeQuote.burnBaseUnits);
 const tx={slot:1001,blockTime:Math.floor(Date.parse(f.options.promotionQuote.createdAt)/1000)+1,transaction:{message:built.transaction.message,signatures:built.transaction.signatures.map(s=>bs58.encode(s))},meta:{err:null,fee:10000,preBalances:pre,postBalances:post,loadedAddresses:loaded,preTokenBalances:[balance(burn+1n)],postTokenBalances:[balance(1n)],innerInstructions:[]}};
 const setup={mint,creator,preparationId:request.preparationId,metadataStatementHash:row.metadataStatementHash,canonicalPolicy:terms,registration:record,native:{signature:partial.creatorSignature}};
 const policyConsent=formatPromotionPolicyConsent({consent,record,transaction:tx,binding}),receipt={...verifyPromotionBurnReceipt({transaction:tx,terms}),binding:{...binding,runtimeReleaseDigest:'e'.repeat(64)},quote:f.options.promotionQuote,nativeQuote:f.options.nativeQuote,promotionPolicy:f.policy,serviceFees:f.pins.serviceFees,baseLaunchServicePolicySha256:f.pins.baseLaunchServicePolicySha256,policyConsent};
 return{...f,row,partial,consent,marker,record,terms,binding,tx,setup,receipt};
}

test('completed paid burn receipt requires the retained public policy consent and actual registration',async t=>{
 const f=await fixture(t),{policyConsent,...old}=f.receipt;
 assert.throws(()=>verifyPromotionBurnReceipt({transaction:f.tx,terms:f.terms,receipt:old}),/consent|record|fields/i);
 assert.throws(()=>verifyPromotionBurnReceipt({transaction:f.tx,terms:f.terms,receipt:f.receipt}),/record|fields/i);
});

test('completed paid receipt rechecks exact signed registration and historical consent after expiry',async t=>{
 const f=await fixture(t);t.mock.method(Date,'now',()=>Date.parse(f.options.promotionQuote.expiresAt)+86400000);
 const input={transaction:f.tx,terms:f.terms,receipt:f.receipt,record:f.record};assert.deepEqual(verifyPromotionBurnReceipt(input),f.receipt);
 for(const field of ['consentId','messageHash','wireHash','launchPolicyHash','policySignature']){const receipt=structuredClone(f.receipt);receipt.policyConsent[field]='f'.repeat(64);assert.throws(()=>verifyPromotionBurnReceipt({...input,receipt}));}
 const record=structuredClone(f.record);record.communityAllocation++;assert.throws(()=>verifyPromotionBurnReceipt({...input,record}));
 const receipt=structuredClone(f.receipt);receipt.policyConsent.binding.programDataSha256='f'.repeat(64);assert.throws(()=>verifyPromotionBurnReceipt({...input,receipt}));
});

async function recordingArchive(t){
 const f=await fixture(t),state={rows:new Map([[f.row.preparationId,f.row],[f.consent.preparationId,f.consent],[f.marker.preparationId,f.marker]]),partial:f.partial,failCommit:false,reads:0},store={},repository={},receipts=new WeakMap(),alias=custodyHash({kind:'protected-v3-launch-wallet',binding:f.binding,mint:f.setup.mint});
 repository.read=async scope=>{state.reads++;if(state.failCommit)throw Error('Uncertain recording COMMIT');const id=scope.aliasKeys?f.row.preparationId:scope.preparationId,row=state.rows.get(id)||null,receipt={},snapshot={row,aliases:scope.aliasKeys?[{key:alias,preparationId:f.row.preparationId}]:[],partials:scope.aliasKeys?[state.partial]:[]};receipts.set(receipt,structuredClone(snapshot));return{receipt};};
 const url=new URL('../server/custody-launch-wallet.mjs?public-consent='+crypto.randomUUID(),import.meta.url).href,controlURL='data:text/javascript,'+encodeURIComponent('export const state={};')+'#'+crypto.randomUUID(),control=await import(controlURL);Object.assign(control.state,{store,repository,receipts});
 const shim='data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import{state as s}from ${JSON.stringify(controlURL)};export function requireOwnedCustodyPreparationRepository(v){assert(v===s.store,'Actual recording store required');return s.repository;}export function requireCustodyPreparationCommit(v,r){assert(r===s.repository&&s.receipts.has(v),'Actual recording COMMIT receipt required');return structuredClone(s.receipts.get(v));}`);
 // Scoped privileged loader replaces repository owner/commit brands only;
 // complete SDK packet, private consent, archive crypto and economics stay real.
 const hook=registerHooks({resolve(specifier,parent,next){return parent.parentURL===url&&['./postgres-store.mjs','./postgres/custody-preparations.mjs'].includes(specifier)?{url:shim,shortCircuit:true}:next(specifier,parent);}});let module;try{module=await import(url);}finally{hook.deregister();}
 return{...f,state,module,input:{store,binding:f.binding,setup:f.setup,transaction:f.tx}};
}

test('paid public consent reader consumes actual archive consent and pre-send marker receipts without new authority',async t=>{
 const f=await recordingArchive(t);assert.equal(typeof f.module.readPromotionLaunchPolicyConsent,'function');assert.deepEqual(await f.module.readPromotionLaunchPolicyConsent(f.input),f.receipt.policyConsent);assert.equal(f.state.reads,3);
 await assert.rejects(f.module.readPromotionLaunchPolicyConsent({...f.input,policySignature:f.record.policySignature}),/exact|fields/i);assert.equal(f.state.reads,3);
 await assert.rejects(f.module.readPromotionLaunchPolicyConsent({...f.input,store:{}}),/recording store/i);assert.equal(f.state.reads,3);
 for(const fault of ['missing-consent','legacy-marker','changed-signature','uncertain-finalizer']){const q=await recordingArchive(t);
  if(fault==='missing-consent')q.state.rows.delete(q.consent.preparationId);if(fault==='legacy-marker')delete q.state.rows.get(q.marker.preparationId).consentId;
  if(fault==='changed-signature')q.state.rows.get(q.consent.preparationId).policySignature=bs58.encode(new Uint8Array(64).fill(7));if(fault==='uncertain-finalizer')q.state.failCommit=true;
  await assert.rejects(q.module.readPromotionLaunchPolicyConsent(q.input),undefined,fault);
 }
});
