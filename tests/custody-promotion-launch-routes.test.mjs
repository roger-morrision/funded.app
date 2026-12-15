import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {promotionLaunchConsentScope} from '../server/custody-launch-promotion-consent.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../server/wallet-referral-http-data.mjs';
import {serviceFeeSnapshot} from '../server/service-fees.mjs';
const api=await import('../server/routes/custody-promotion-launch.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const processFetch=globalThis.fetch;

test('promotion launch route factory rejects copied owners and injected authority before callbacks',()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchRoutes,'function');
 let reads=0;const options={};
 for(const field of ['store','generation','custodyClient','walletReferralClient','referralAuth','body','respond'])Object.defineProperty(options,field,{enumerable:true,get(){reads++;throw Error('OWNER GETTER');}});
 assert.throws(()=>api.createCustodyPromotionLaunchRoutes(options),/exact|data|field/i);assert.equal(reads,0);
 const fake={store:{},generation:{},custodyClient:{},walletReferralClient:{},referralAuth:{},body(){reads++;},respond(){reads++;}};
 for(const extra of [{fetchImpl(){}},{authorize(){}},{env:{}},{policy:{}},{allowExpired:true}])assert.throws(()=>api.createCustodyPromotionLaunchRoutes({...fake,...extra}),/exact|field/i);
 assert.throws(()=>api.createCustodyPromotionLaunchRoutes(fake),/actual|owned|generation/i);assert.equal(reads,0);
});

test('promotion launch route access cannot be copied from JSON or bypassed by a session callback',async()=>{
 assert.equal(typeof api.requirePromotionLaunchAccess,'function');let reads=0;const pins={};
 Object.defineProperty(pins,'input',{get(){reads++;throw Error('CALLER PIN');}});
 for(const access of [{},{wallet:'owner'},{assertCurrent(){reads++;}},{financialAdmission:true}])await assert.rejects(api.requirePromotionLaunchAccess(access,pins),/actual|private|access/i);
 assert.equal(reads,0);
});

async function logicalBridge(t){
 // These loader identities are test-owned. They qualify bridge ordering and
 // projections only, not actual app/identity/SQL/native provenance or a send.
 const f=custodyPromotionBuildFixture(t),suffix='?logical-bridge='+crypto.randomUUID(),routeURL=new URL('../server/routes/custody-promotion-launch.mjs'+suffix,import.meta.url).href,
  clientURL=new URL('../server/custody-launch-promotion-client.mjs'+suffix,import.meta.url).href;
 const descriptor={version:1,generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest},wallet=String(f.payer.publicKey),mint=String(f.mint.publicKey);
 const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',
  FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),FUNDED_API_ONLY:'true',FUNDED_SKIP_LOCAL_ENV:'true',
  FUNDED_SIGNER_URL:'https://private-promotion.invalid/',FUNDED_SIGNER_TOKEN_FILE:'/run/test-only/dummy-token'};
 const generation={generationId:f.pins.generationId,cluster:'devnet',genesisHash:f.pins.genesisHash,deployment:{programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority}};
 const shim='data:text/javascript,'+encodeURIComponent(`// Isolated fixture ${routeURL}\nconst descriptor=${JSON.stringify(descriptor)},wallet=${JSON.stringify(wallet)},mint=${JSON.stringify(mint)};
 export const state={events:[],sessions:0,releases:0,tokenReads:0,wallet,expiresAt:Date.now()+60000};
 export const store={async read(){state.events.push('store');return structuredClone(state.view);}},identity={};
 state.view={devnetGenerationLaunchPreparations:{[mint]:{id:'12345678-1234-4123-8123-123456789abc',mint,creator:wallet,kind:'protected-v3-launch',binding:descriptor}}};
 export const generation={publicDescriptor:()=>structuredClone(descriptor),assertStoreBindings(p){if(p.store!==store)throw Error('wrong logical store');},async assertReleaseCurrent(){state.events.push('release');state.releases++;await state.onRelease?.();}};
 export const actual={policy:{version:3,generation:${JSON.stringify(generation)}},context:{env:${JSON.stringify(env)}}};
 export function requireDevnetGenerationAdmission(value){if(value!==generation)throw Error('Actual logical generation required');return actual;}
 export function requirePostgresStoreIdentity(value){if(value!==store)throw Error('Owned logical store required');return identity;}
 export function requirePostgresStoreIsolation(value){requirePostgresStoreIdentity(value);return{component:'app'};}
 export async function assertPostgresStoreIsolationCurrent(value){requirePostgresStoreIdentity(value);state.events.push('isolation');await state.onIsolation?.();}
 export function readCustodyResidentToken(value){if(value!==actual.context.env)throw Error('wrong env');state.tokenReads++;state.events.push('token');return 'synthetic-dummy-token-not-a-real-secret';}
 export const custodyClient={},walletReferralClient={},referralAuth={requiresWalletReferralIdentity:()=>true,async session(cookie){state.sessions++;state.events.push('session'+state.sessions);await state.onSession?.(state.sessions,cookie);return state.wallet?{wallet:state.wallet,expiresAt:state.expiresAt}:null;}};
 export function requireOwnedCustodyResidentClient(value,p){if(value!==custodyClient||p.store!==store||p.generation!==generation)throw Error('Owned logical custody client required');}
 export function requireWalletReferralClient(value,p){if(value!==walletReferralClient||p.store!==store)throw Error('Owned logical identity client required');}
 export function requireOwnedReferralAuth(value,p){if(value!==referralAuth||p.store!==store||p.walletReferralClient!==walletReferralClient)throw Error('Owned logical auth required');}`);
 const redirects=['devnet-generation-admission.mjs','postgres-store.mjs','custody-resident-token.mjs','custody-resident-client.mjs','wallet-referral-client.mjs','referral-auth.mjs'];
 const hook=registerHooks({resolve(specifier,context,next){
  if(context.parentURL===routeURL||context.parentURL===clientURL){
   if(specifier.endsWith('/custody-launch-promotion-client.mjs'))return{url:clientURL,shortCircuit:true};
   if(specifier.endsWith('/routes/custody-promotion-launch.mjs'))return{url:routeURL,shortCircuit:true};
   if(redirects.some(name=>specifier.endsWith('/'+name)))return{url:shim,shortCircuit:true};
  }return next(specifier,context);
 }});
 let module,client,control;try{module=await import(routeURL);client=await import(clientURL);control=await import(shim);}finally{hook.deregister();}
 const response={mint,preparationId:'c'.repeat(64),messageHash:'d'.repeat(64),signature:'2'.repeat(88),status:'submitted',originalOnly:true,financialAdmission:false};
 const ctx={...f,...control,module,client,wallet,mint,calls:[],response};
 globalThis.fetch=async(url,options)=>{ctx.calls.push({url:String(url),options});control.state.events.push('fetch');await ctx.onFetch?.(url,options);return new Response(typeof ctx.response==='string'?ctx.response:JSON.stringify(ctx.response),{status:ctx.responseStatus||200});};
 t.after(()=>{globalThis.fetch=processFetch;});
 const routes=module.createCustodyPromotionLaunchRoutes({...Object.fromEntries(['store','generation','custodyClient','walletReferralClient','referralAuth'].map(k=>[k,control[k]])),
  body:async req=>req.input,respond(res,status,value){res.status=status;res.value=value;}});ctx.routes=routes;t.after(async()=>{routes.stop();await routes.drain();});
 ctx.request=async(action,input={mint,preparationId:'c'.repeat(64)},patch={})=>{
  const req={method:'POST',headers:{origin:WALLET_IDENTITY_ORIGIN,cookie:'funded_referral_session='+'x'.repeat(43)},input,...patch},res={headers:{},setHeader(k,v){this.headers[k]=v;}};
  ctx.req=req;await routes.handle(req,res,new URL('/api/custody/promotion-launch/'+action,'https://funded.vip'));return res;
 };return ctx;
}

test('logical promotion submit uses the fixed private URL token-before-session ordering and complete 30 second deadline',async t=>{
 const f=await logicalBridge(t),timeout=AbortSignal.timeout;let observed;
 AbortSignal.timeout=ms=>{observed=ms;return timeout(ms);};t.after(()=>{AbortSignal.timeout=timeout;});
 const result=await f.request('submit');assert.equal(result.status,200);assert.equal(f.calls.length,1);assert.equal(observed,30000);
 assert.equal(f.calls[0].url,'https://private-promotion.invalid/custody/promotion-launch/submit');assert.equal(f.calls[0].options.redirect,'error');assert.equal(f.calls[0].options.method,'POST');
 assert.deepEqual(JSON.parse(f.calls[0].options.body),{mint:f.mint,preparationId:'c'.repeat(64)});
 assert.equal(f.state.events.indexOf('session2'),f.state.events.indexOf('fetch')-1);assert(f.state.events.indexOf('token')<f.state.events.indexOf('session2'));assert.equal(f.state.sessions,3);
 assert.equal(result.headers['cache-control'],'no-store');
});

test('logical promotion submit rechecks revocation and cookie replacement after client release awaits before dispatch',async t=>{
 for(const fault of ['revoked','cookie']){
  const f=await logicalBridge(t);f.state.onRelease=()=>{if(f.state.releases===3){if(fault==='revoked')f.state.wallet=null;else f.req.headers.cookie='funded_referral_session='+'y'.repeat(43);}};
  assert.equal((await f.request('submit')).status,503);assert.equal(f.calls.length,0);
 }
});

test('logical promotion submit synchronously refuses expiry between the last identity await and private fetch',async t=>{
 const f=await logicalBridge(t),now=Date.now;let clock=now(),advanced=false;f.state.expiresAt=clock+100;
 Date.now=()=>{const value=clock;if(f.state.sessions===2&&!advanced){advanced=true;queueMicrotask(()=>{clock+=101;});}return value;};t.after(()=>{Date.now=now;});
 assert.equal((await f.request('submit')).status,503);assert.equal(advanced,true);assert.equal(f.calls.length,0);
});

test('logical promotion route rechecks identity after the private response without issuing another submit',async t=>{
 for(const fault of ['revoked','cookie']){
  const f=await logicalBridge(t);f.onFetch=()=>{if(fault==='revoked')f.state.wallet=null;else f.state.onSession=n=>{if(n===3)f.req.headers.cookie='funded_referral_session='+'y'.repeat(43);};};
  const result=await f.request('submit');assert.equal(result.status,503,fault);assert.equal(f.calls.length,1);assert.equal(f.calls[0].url.endsWith('/submit'),true);
 }
});

test('logical promotion default-off wrong-origin wrong-owner and extra public fields cannot reach credentials or fetch',async t=>{
 const f=await logicalBridge(t);f.actual.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED='false';assert.equal((await f.request('submit')).status,503);
 assert.equal(f.state.tokenReads,0);f.actual.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED='true';
 assert.equal((await f.request('submit',undefined,{headers:{origin:'https://other.invalid'}})).status,403);
 assert.equal((await f.request('submit',{mint:f.mint,preparationId:'c'.repeat(64),allowExpired:true})).status,503);
 f.state.view.devnetGenerationLaunchPreparations[f.mint].creator=String(Keypair.fromSeed(new Uint8Array(32).fill(77)).publicKey);
 assert.equal((await f.request('submit')).status,403);assert.equal(f.calls.length,0);assert.equal(f.state.tokenReads,0);
});

test('logical promotion archive alone appends bounded signed wire after session loss with no signing or submit dispatch',async t=>{
 const f=await logicalBridge(t),creator=Keypair.fromSeed(new Uint8Array(32).fill(71)),mint=Keypair.fromSeed(new Uint8Array(32).fill(72));
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:creator.publicKey,recentBlockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(73)).publicKey),
  instructions:[SystemProgram.createAccount({fromPubkey:creator.publicKey,newAccountPubkey:mint.publicKey,lamports:1,space:0,programId:SystemProgram.programId})]}).compileToV0Message());tx.sign([creator,mint]);
 const encoded=Buffer.from(tx.serialize()).toString('base64');
 f.state.wallet=null;f.response={schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:'c'.repeat(64),messageHash:decodeCustodyWire(encoded).messageHash,walletSigners:[String(creator.publicKey),String(mint.publicKey)],status:'recovery-only',originalOnly:true,platformEconomicsApproved:false,financialAdmission:false};
 const result=await f.request('archive',{mint:String(mint.publicKey),preparationId:'c'.repeat(64),walletTransactionBase64:Buffer.from(tx.serialize()).toString('base64')},{headers:{origin:WALLET_IDENTITY_ORIGIN}});
 assert.equal(result.status,200);assert.equal(f.state.sessions,0);assert.equal(f.state.releases,0);assert.equal(f.calls.length,1);assert(f.calls[0].url.endsWith('/archive'));
});

test('logical promotion projection accepts canonical config quote and construction but rejects nested private data',async t=>{
 const f=await logicalBridge(t),descriptor=f.generation.publicDescriptor();
 const config={...f.options.config,programDataSha256:f.pins.programDataSha256,generationAdmission:descriptor,beneficiaryRoutingOnChainEnforced:true,atomicLaunchV1:{enabled:false},
  agency:{version:'marketing-agency-v1',configRevision:f.policy.promotionAgency.revision,selectedAgents:[...f.policy.promotionAgency.selectedAgents]},reserve:{authority:f.pins.authority,programId:f.pins.programId,lookupTable:f.options.config.reserve.lookupTable},
  serviceFees:{...f.pins.serviceFees,hash:f.options.quote.policyHash,recipient:f.options.quote.recipient},promotionPolicy:f.policy,promotionPins:f.pins,financialAdmission:false,reasons:[]};
 f.response=config;assert.equal((await f.request('config',{})).status,200);
 f.response={serviceQuote:f.options.quote,promotionQuote:f.options.promotionQuote,nativeQuote:f.options.nativeQuote,financialAdmission:false};
 assert.equal((await f.request('quote',{mint:f.mint,tier:'pro'})).status,200);
 const built=await buildCustodyPromotionLaunchTransaction(f.options),encoded=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(encoded);
 const constructed={schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:'c'.repeat(64),messageHash:wire.messageHash,walletSigners:wire.requiredSigners,status:'prepared',originalOnly:true,platformEconomicsApproved:false,financialAdmission:false,
  unsignedTransactionBase64:encoded,economics:{creatorDebitLamports:String(BigInt(f.options.quote.amountLamports)+10000n),networkFeeLamports:'10000',treasuryCreditLamports:f.options.quote.amountLamports},registration:built.registration,
  lastValidBlockHeight:built.lastValidBlockHeight,serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id};
 const construct={mint:f.mint,serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,input:f.options.input,reviewedCost:f.options.reviewedCost};
 f.response=constructed;assert.equal((await f.request('construct',construct)).status,200);
 for(const fault of ['config-fees','quote-pool','registration']){
  let action,input;
  if(fault==='config-fees'){f.response=structuredClone(config);f.response.serviceFees.policy={...f.response.serviceFees.policy,pricingEvidence:{payerTokenBalance:'private'}};action='config';input={};}
  if(fault==='quote-pool'){f.response={serviceQuote:f.options.quote,promotionQuote:{...f.options.promotionQuote,pool:{payerTokenBalance:'private'}},nativeQuote:f.options.nativeQuote,financialAdmission:false};action='quote';input={mint:f.mint,tier:'pro'};}
  if(fault==='registration'){f.response=structuredClone(constructed);f.response.registration.feeDistribution.pricingEvidence={payerTokenBalance:'private'};action='construct';input=construct;}
  const result=await f.request(action,input);assert.equal(result.status,503,fault);assert(!JSON.stringify(result.value).includes('payerTokenBalance'));
 }
});

test('logical promotion archive acknowledgement must bind its message hash and signer inventory to the appended wire',async t=>{
 const f=await logicalBridge(t),built=await buildCustodyPromotionLaunchTransaction(f.options);built.transaction.sign([f.payer,f.options.mint]);
 const encoded=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(encoded);
 const response={schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:'c'.repeat(64),messageHash:wire.messageHash,walletSigners:wire.requiredSigners,status:'wallet-archived',originalOnly:true,platformEconomicsApproved:false,financialAdmission:false};
 const input={mint:f.mint,preparationId:'c'.repeat(64),walletTransactionBase64:encoded};
 f.response={...response,messageHash:'d'.repeat(64)};assert.equal((await f.request('archive',input)).status,503);
 f.response=response;assert.equal((await f.request('archive',input)).status,200);
});

test('logical promotion public projection rejects oversized or private-bearing responses and snapshots request data before awaits',async t=>{
 for(const fault of ['oversized','private']){
  const f=await logicalBridge(t);f.response=fault==='oversized'?' '.repeat(16385):{...f.response,pricingEvidence:{payerTokenBalance:'not-public'}};
  const result=await f.request('submit');assert.equal(result.status,503);assert.equal(f.calls.length,1);assert(!JSON.stringify(result.value).includes('payerTokenBalance'));
 }
 const f=await logicalBridge(t),input={mint:f.mint,preparationId:'c'.repeat(64)};f.state.onRelease=()=>{input.mint='changed-caller-input';};
 assert.equal((await f.request('submit',input)).status,200);assert.equal(JSON.parse(f.calls[0].options.body).mint,f.mint);
});

test('logical promotion consent dispatch retains the owner handoff and exposes only the original-bound durable receipt',async t=>{
 const f=await logicalBridge(t),input={mint:f.mint,preparationId:'c'.repeat(64),policySignature:'2'.repeat(88)};
 const saved={mint:f.mint,preparationId:input.preparationId,messageHash:'d'.repeat(64),consentId:promotionLaunchConsentScope(input.preparationId).preparationId,originalOnly:true,financialAdmission:false};
 f.response=saved;assert.equal((await f.request('consent',input)).status,200);assert.equal(f.calls[0].url,'https://private-promotion.invalid/custody/promotion-launch/consent');
 assert.deepEqual(JSON.parse(f.calls[0].options.body),input);assert.equal(f.state.events.indexOf('session2'),f.state.events.indexOf('fetch')-1);
 for(const bad of [{...saved,reviewFacts:{payerTokenBalance:'private'}},{...saved,consentId:'f'.repeat(64)},{...saved,preparationId:'f'.repeat(64)}]){
  f.response=bad;assert.equal((await f.request('consent',input)).status,503);
 }
});

test('logical paid setup accepts only original IDs from a new client without a browser policy signature',async t=>{
 const f=await logicalBridge(t),input={mint:f.mint,preparationId:'c'.repeat(64)};
 f.response={mint:f.mint,setupId:'e'.repeat(64),stage:'native-created-setup-pending'};
 assert.equal((await f.request('setup',input)).status,200);assert.equal(f.calls.length,1);assert.deepEqual(JSON.parse(f.calls[0].options.body),input);
 assert.equal((await f.request('setup',{...input,policySignature:'2'.repeat(88)})).status,503);assert.equal(f.calls.length,1);
});

async function zeroServiceProjection(t){
 const f=await logicalBridge(t);f.pins.serviceFees.policy.launchLamports='0';
 const fees=serviceFeeSnapshot({adminSettings:{serviceFees:f.pins.serviceFees}});f.options.quote.amountLamports='0';f.options.quote.policyHash=fees.hash;f.options.promotionQuote.serviceFeeHash=fees.hash;f.options.reviewedCost.serviceLamports='0';
 const built=await buildCustodyPromotionLaunchTransaction(f.options),encoded=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(encoded);
 const prepared={schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:'c'.repeat(64),messageHash:wire.messageHash,walletSigners:wire.requiredSigners,status:'prepared',originalOnly:true,platformEconomicsApproved:false,financialAdmission:false,
  unsignedTransactionBase64:encoded,economics:{creatorDebitLamports:'10000',networkFeeLamports:'10000',treasuryCreditLamports:'0'}};
 const construct={mint:f.mint,serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,input:f.options.input,reviewedCost:f.options.reviewedCost};
 const prepare={mint:f.mint,preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,transactionBase64:encoded,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 const constructed={...prepared,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight,serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id};
 return{...f,built,prepared,construct,prepare,constructed,original:f};
}

test('logical promotion quote projection accepts a canonical zero SOL service fee without changing positive RICH burn',async t=>{
 const f=await zeroServiceProjection(t),bridge=f.original;
 bridge.response={serviceQuote:f.options.quote,promotionQuote:f.options.promotionQuote,nativeQuote:f.options.nativeQuote,financialAdmission:false};
 const result=await f.request('quote',{mint:f.mint,tier:'pro'});assert.equal(result.status,200);assert.equal(result.value.serviceQuote.amountLamports,'0');assert(BigInt(result.value.nativeQuote.burnBaseUnits)>0n);
 for(const amount of ['-1','00','01','18446744073709551616']){bridge.response={serviceQuote:{...f.options.quote,amountLamports:amount},promotionQuote:f.options.promotionQuote,nativeQuote:f.options.nativeQuote,financialAdmission:false};assert.equal((await f.request('quote',{mint:f.mint,tier:'pro'})).status,503);}
});

test('logical promotion prepare projects canonical zero treasury credit while creator and network debits remain positive',async t=>{
 const f=await zeroServiceProjection(t),bridge=f.original;bridge.response=f.prepared;
 const result=await f.request('prepare',f.prepare);assert.equal(result.status,200);assert.equal(result.value.economics.treasuryCreditLamports,'0');assert(BigInt(result.value.economics.networkFeeLamports)>0n);
 for(const field of ['creatorDebitLamports','networkFeeLamports']){bridge.response={...f.prepared,economics:{...f.prepared.economics,[field]:'0'}};assert.equal((await f.request('prepare',f.prepare)).status,503);}
 for(const amount of ['-1','00','01']){bridge.response={...f.prepared,economics:{...f.prepared.economics,treasuryCreditLamports:amount}};assert.equal((await f.request('prepare',f.prepare)).status,503);}
});

test('logical promotion construct projects a zero SOL service review and registration with positive buy and RICH limits',async t=>{
 const f=await zeroServiceProjection(t),bridge=f.original;bridge.response=f.constructed;
 const result=await f.request('construct',f.construct);assert.equal(result.status,200);assert.equal(result.value.registration.launchServiceFee.amountLamports,'0');assert.equal(JSON.parse(f.calls[0].options.body).reviewedCost.serviceLamports,'0');
 for(const amount of ['-1','00','01']){bridge.response={...f.constructed,registration:{...f.built.registration,launchServiceFee:{...f.built.registration.launchServiceFee,amountLamports:amount}}};assert.equal((await f.request('construct',f.construct)).status,503);}
});
