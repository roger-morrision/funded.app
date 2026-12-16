import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
import {Keypair,Transaction,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {buildCustodyPumpCollection,pumpKeeperPolicy} from '../server/custody-native-pump-collection-adapter.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {devnetGenerationDigest as hash} from '../server/devnet-generation-policy.mjs';

async function logical(t,filename){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options);built.transaction.sign([f.payer,f.mint]);
 const signature=bs58.encode(built.transaction.signatures[0]),record={...built.registration,signature,onchainVerified:true,creator:built.registration.pumpFeeRoute.router},mint=record.mint,keeper=Keypair.fromSeed(new Uint8Array(32).fill(86));record.pumpFeeRoute.transaction=signature;
 const binding={generationIdentityDigest:f.pins.generationIdentityDigest},g={generationId:f.pins.generationId,cluster:'devnet',genesisHash:f.pins.genesisHash,baseline:{slot:1},deployment:{programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority,keeper:String(keeper.publicKey)},appTradeFees:{treasury:String(f.payer.publicKey),referralVault:f.options.quote.recipient}};
 const env={FUNDED_V3_COLLECTION_ENABLED:'true',FUNDED_V3_AGENCY_ENABLED:'true',FUNDED_V3_SETTLEMENT_ENABLED:'true',FUNDED_V3_AUTO_SETTLEMENT_ENABLED:'true',FUNDED_CUSTODY_KEEPER_POLICY_FILE:'/run/test/keeper.json',FUNDED_CUSTODY_KEEPER_POLICY_SHA256:'a'.repeat(64)},store={},generation={},context={store,env,policy:{generation:g},custodyBootstrap:{}},identity={},repo={};
 const sourceHash='d'.repeat(64),scope={generation,generationIdentityDigest:binding.generationIdentityDigest,sourceHash,nativeSlot:2},promotion={promotionReceiptHash:'b'.repeat(64),agencyRevision:f.policy.promotionAgency.revision,consentId:'c'.repeat(64),reviewHash:'d'.repeat(64),launchPolicyHash:hash(canonicalLaunchPolicy(record)),walletPreparationId:'e'.repeat(64)},terms={creator:record.creatorWallet,split:record.pumpFeeRoute.protocolSplit,policy:canonicalLaunchPolicy(record),promotionAgency:f.policy.promotionAgency};
 const collectionBuilt=await buildCustodyPumpCollection({generationId:g.generationId,...g.deployment,mint,settledLamports:'0'},String(f.mint.publicKey));collectionBuilt.transaction.sign(keeper);
 const collectionSignature=bs58.encode(collectionBuilt.transaction.signature),native={slot:10,blockTime:1797340000,transaction:{message:collectionBuilt.transaction.compileMessage(),signatures:[collectionSignature]},meta:{err:null}},collection={mint,signature:collectionSignature,programId:g.deployment.programId,scope:'per-mint-v3',cluster:'devnet',status:'collected',onchainVerified:true,attribution:'mint-verified',router:record.pumpFeeRoute.router,claimId:'5'.repeat(64),collectedLamports:100000000,slot:10,custodyReservationId:'f'.repeat(64)};
 collection.claimId=createHash('sha256').update('funded-v3-pump-collection:').update(collectionSignature).digest('hex');
 const projection={launches:{[mint]:record},collections:{[collectionSignature]:collection},v3Settlements:{}},facts={descriptor:{version:1,generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,mint,sourceHash,promotion,financialAdmission:false},terms},cap={};
 const state={valid:true,context,store,generation,g,identity,repo,scope,facts,cap,projection,baseReads:0,privateReads:0,capChecks:0,privateCollection:{reservationId:collection.custodyReservationId,request:{generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,authority:g.deployment.authority,sources:[{kind:'protected-v3-launch',mint,sourceHash}]},original:{signature:collectionSignature},terminal:{outcome:'succeeded',nativeEvidence:{kind:'exact-pump-curve-sol-collection-v1',source:{sourceHash,generationIdentityDigest:binding.generationIdentityDigest,promotion,promotionAgency:f.policy.promotionAgency},collection}}}};
 state.privateCollection.terminal.nativeEvidence.source.promotionTerms=terms.policy;
 Object.assign(generation,{assertStoreBindings(){},assertReleaseCurrent:async()=>{},publicDescriptor:()=>binding,inspectSource:async()=>scope});store.read=async()=>structuredClone(state.projection);repo.read=async()=>{state.privateReads++;return structuredClone(state.privateCollection);};
 const connection={getTransaction:async()=>native,getSignatureStatuses:async()=>({context:{slot:10},value:[{confirmationStatus:'finalized',slot:10,err:null}]})};context.connection=connection;
 const controlURL='data:text/javascript,'+encodeURIComponent('export const s={};')+'#'+crypto.randomUUID();Object.assign((await import(controlURL)).s,state);const s=(await import(controlURL)).s;
 repo.read=async()=>{s.privateReads++;return structuredClone(s.privateCollection);};store.read=async()=>structuredClone(s.projection);
 const shim=code=>'data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import{s}from ${JSON.stringify(controlURL)};${code}`),url=new URL('../server/'+filename+'?paid-unitA='+crypto.randomUUID(),import.meta.url).href;
 // Actual SDK construction/signatures and paid terms stay real. Scoped loader
 // replaces actual owners/source grants/native collection observation only;
 // this does not qualify SQL, source admission or a validator transaction.
 const exactURL=new URL('../server/custody-launch-service-quote.mjs',import.meta.url).href,replacements=new Map([
  ['./postgres-store.mjs',shim("export function requirePostgresStoreIdentity(v){assert(v===s.store);return s.identity;}export function requireOwnedCustodyReservationRepository(v){assert(v===s.store);return s.repo;}")],
  ['./devnet-generation-admission.mjs',shim("export function requireDevnetGenerationAdmission(v){assert(v===s.generation);return{context:s.context,store:s.store,policy:s.context.policy};}export function requireDevnetGenerationSourceIdentity(v){assert(v===s.scope);return s.scope;}")],
  ['./custody-launch-service-quote.mjs',shim(`export{launchServiceExact}from ${JSON.stringify(exactURL)};export function readCustodyPolicyFile(){return s.keeperPolicy;}export function readCustodyLaunchServicePolicy(){s.baseReads++;throw Error('Paid source must not select Standard policy');}`)],
  ['./custody-launch-promotion-source.mjs',shim("export async function verifyPromotionSourceEligibility(p){assert(s.valid&&p.context===s.context&&p.generation===s.generation&&p.mint===s.facts.descriptor.mint&&p.sourceHash===s.facts.descriptor.sourceHash);return s.cap;}export function requirePromotionSourceEligibility(v,p){s.capChecks++;assert(s.valid&&v===s.cap&&p.context===s.context&&p.generation===s.generation&&p.mint===s.facts.descriptor.mint&&p.sourceHash===s.facts.descriptor.sourceHash,'Actual scoped paid source capability required');return structuredClone(s.facts);}")],
  ['./v3-collection-proof.mjs',shim("export async function verifyV3PumpCollection(){return{router:s.projection.collections[s.collectionSignature].router,claimId:Buffer.from(s.projection.collections[s.collectionSignature].claimId,'hex'),expectedLamports:100000000n};}")],
  ['./v3-launch-readiness.mjs',shim("export async function verifyV3LaunchRouterReadiness(){if(s.invalidateAfterReadiness)s.valid=false;return{ready:true,protectedPolicy:true,configuredRouter:s.projection.launches[s.facts.descriptor.mint].pumpFeeRoute.router};}")],
 ]);
 s.keeperPolicy=pumpKeeperPolicy(g,binding);s.collectionSignature=collectionSignature;
 const hook=registerHooks({resolve(specifier,parent,next){const replacement=parent.parentURL===url&&replacements.get(specifier);return replacement?{url:replacement,shortCircuit:true}:next(specifier,parent);}});let module;try{module=await import(url);}finally{hook.deregister();}
 return{...f,state:s,module,record,mint,collectionSignature,g,binding,sourceHash,blockhash:String(f.mint.publicKey)};
}

test('logical paid collection prepares the existing keeper-only SDK wire from an actual scoped paid source capability',async t=>{
 const f=await logical(t,'custody-native-pump-collection-adapter.mjs'),request=await f.module.prepareCustodyPumpCollectionRequest({store:f.state.store,generation:f.state.generation,mint:f.mint,settledLamports:'0',blockhash:f.blockhash,lastValidBlockHeight:100});
 assert.equal(request.resourceKey,'pump-curve-sol:'+f.g.deployment.programId+':'+f.mint);assert.equal(request.authority,f.g.deployment.authority);
 const tx=Transaction.from(Buffer.from(request.transactionBase64,'base64'));assert.equal(String(tx.feePayer),f.g.deployment.keeper);assert.equal(f.state.baseReads,0);assert(f.state.capChecks>0);
});

test('logical paid settlement rejoins its exact private collection original before the unchanged authority-only SDK wire',async t=>{
 const f=await logical(t,'custody-native-v3-settlement-adapter.mjs'),request=await f.module.prepareCustodyV3SettlementRequest({store:f.state.store,generation:f.state.generation,collectionSignature:f.collectionSignature,blockhash:f.blockhash,lastValidBlockHeight:100});
 assert.equal(request.resourceKey,'v3-settlement:'+f.g.deployment.programId+':'+f.mint);assert.equal(request.adapter.kind,'v3-settlement-sol');
 assert.equal(f.state.privateReads,1);assert.equal(f.state.baseReads,0);const tx=Transaction.from(Buffer.from(request.transactionBase64,'base64'));assert.equal(String(tx.feePayer),f.g.deployment.authority);
});

test('logical paid downstream refuses foreign source pins and private collection substitutions before issuing a new request',async t=>{
 for(const fault of ['source','generation','paid-policy','private-signature','private-mode']){
  const f=await logical(t,'custody-native-v3-settlement-adapter.mjs');
  if(fault==='source')f.state.facts.descriptor.sourceHash='1'.repeat(64);if(fault==='generation')f.state.facts.descriptor.generationIdentityDigest='1'.repeat(64);
  if(fault==='paid-policy')f.state.facts.terms.policy.promotion.amountTokens++;
  if(fault==='private-signature')f.state.privateCollection.original.signature=f.record.signature;if(fault==='private-mode')delete f.state.privateCollection.terminal.nativeEvidence.source.promotion;
  await assert.rejects(f.module.prepareCustodyV3SettlementRequest({store:f.state.store,generation:f.state.generation,collectionSignature:f.collectionSignature,blockhash:f.blockhash,lastValidBlockHeight:100}),undefined,fault);
 }
});

test('logical paid settlement rechecks the actual source owner after slow native readiness before returning its request',async t=>{
 const f=await logical(t,'custody-native-v3-settlement-adapter.mjs');f.state.invalidateAfterReadiness=true;
 await assert.rejects(f.module.prepareCustodyV3SettlementRequest({store:f.state.store,generation:f.state.generation,collectionSignature:f.collectionSignature,blockhash:f.blockhash,lastValidBlockHeight:100}),/paid source|capability/i);
});
