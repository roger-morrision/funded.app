import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {decodeCustodyWire,custodyHash} from '../server/custody-native-costs.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {launchReserveInstructions} from '../launch-community-reserve.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';

async function fixture(t,options={}){
 const f=custodyPromotionBuildFixture(t,options),built=await buildCustodyPromotionLaunchTransaction(f.options),unsigned=Buffer.from(built.transaction.serialize()).toString('base64');
 built.transaction.sign([f.payer,f.mint]);const signed=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(signed),now=Date.now();
 const binding={generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:f.pins.genesisHash,authority:f.pins.authority,programId:f.pins.programId,programDataSha256:f.pins.programDataSha256};
 const request={mint:String(f.mint.publicKey),preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,
  transactionBase64:unsigned,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 const loaded=built.transaction.message.resolveAddressTableLookups([f.state.table]),resolved={writable:loaded.writable.map(String),readonly:loaded.readonly.map(String)};
 const lease={mint:request.mint,creatorWallet:String(f.payer.publicKey),registered:false,expiresAt:now+600000,holdUntil:now+600000};
 const material={version:1,kind:'protected-v3-launch-wallet',launchMode:'paid-promotion',binding,request,metadataStatementHash:'b'.repeat(64),messageHash:wire.messageHash,walletSigners:[String(f.payer.publicKey),request.mint],
  economics:{creatorDebitLamports:String(BigInt(f.options.quote.amountLamports)+10000n),networkFeeLamports:'10000',treasuryCreditLamports:f.options.quote.amountLamports},resolved,tickerLease:{symbol:'PROMO',lease}};
 const row={...material,preparationId:custodyHash(material),createdAt:new Date(now).toISOString()},partial={version:1,preparationId:row.preparationId,publicKey:row.walletSigners[0],mint:request.mint,walletTransactionBase64:signed,
  creatorSignature:wire.signatures[0].signature,mintSignature:wire.signatures[1].signature,messageHash:wire.messageHash,wireHash:wire.wireHash,financialAdmission:false};
 const registration=structuredClone(request.registration);registration.signature=registration.pumpFeeRoute.transaction=partial.creatorSignature;
 registration.policyStatement=launchPolicyStatement(registration);registration.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(registration.policyStatement),f.payer.secretKey));
 const canonicalPolicy=canonicalLaunchPolicy(registration),reserve=launchReserveInstructions({mint:f.mint.publicKey,payer:f.payer.publicKey,programId:f.pins.programId,authority:f.pins.authority,reserveTokens:Number(built.reserveTokens),decimals:6});
 const facts={version:1,kind:'paid-promotion-protected-launch-creator-consent',mint:request.mint,creator:row.walletSigners[0],preparationId:request.preparationId,messageHash:row.messageHash,wireHash:partial.wireHash,
  signature:partial.creatorSignature,metadataStatementHash:row.metadataStatementHash,launchPolicyHash:custodyHash(canonicalPolicy),policyStatement:registration.policyStatement,canonicalPolicy,serviceQuoteId:request.serviceQuoteId,promotionQuoteId:request.promotionQuoteId,
  reserveTokens:built.reserveTokens,reserveBaseUnits:String(reserve.amount),reserveVault:String(reserve.vault),reserveDestination:String(reserve.destination),nativeSlot:1000,
  promotionBurnBaseUnits:f.options.nativeQuote.burnBaseUnits,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:f.options.nativeQuote.tokenDecimals,fundedMint:f.policy.fundedMint,payerTokenAccount:String(f.richAta),reviewExpiresAt:now+15000,
  platformEconomicsApproved:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
 const moduleURL=new URL('../server/custody-launch-wallet.mjs?consent-recording='+crypto.randomUUID(),import.meta.url).href,
  economicsURL=new URL('../server/custody-launch-promotion-economics.mjs?consent-recording='+crypto.randomUUID(),import.meta.url).href;
 const shim='data:text/javascript,'+encodeURIComponent(`// ${moduleURL}\nconst seed=${JSON.stringify({row,partial,facts,lease,now,binding,signature:registration.policySignature})};
 const receipts=new WeakMap();export const state={...seed,rows:new Map([[seed.row.preparationId,seed.row]]),proof:{},verifyCalls:0,capacityCalls:0,sends:0,inserts:0,commitCalls:0,queue:Promise.resolve()};
 function snapshot(scope){const row=state.rows.get(scope.preparationId)||null;return{row,partials:row?.kind==='protected-v3-launch-wallet'?[state.partial]:[],aliases:[],preparationId:scope.preparationId};}
 function receipt(scope){const value=structuredClone(snapshot(scope));if(state.readbackChanged&&value.row?.kind==='promotion-v3-launch-consent')value.row.messageHash='f'.repeat(64);const receipt={};receipts.set(receipt,value);return{...value,receipt};}
 export const repository={async read(scope){return receipt(scope);},transact(scope,work){const op=state.queue.then(async()=>{state.commitCalls++;const output=await work({...structuredClone(snapshot(scope)),databaseNow:state.now});await state.afterWork?.(scope,output);if(!state.rows.has(scope.preparationId)){state.inserts++;state.rows.set(scope.preparationId,structuredClone(output.row));}if(state.commitError)throw Error('SYNTHETIC COMMIT ACK LOST');return receipt(scope);});state.queue=op.catch(()=>{});return op;}};
 export const store={async read(){return{launches:{},launchSymbolReservations:{PROMO:state.lease}};},async readMetadata(){return{symbol:'PROMO',mint:state.row.request.mint,creatorWallet:state.row.walletSigners[0],cluster:'devnet'};}};
 export const connection={async getFeeForMessage(){return{context:{slot:1000},value:10000};},async getMultipleAccountsInfoAndContext(addresses){return{context:{slot:1000},value:addresses.map(address=>({lamports:String(address)===state.row.walletSigners[0]?10000000000:2000000}))};},async simulateTransaction(_tx,options){state.simulations=(state.simulations||0)+1;state.simulationAddresses=options.accounts.addresses;await state.onSimulate?.(state.simulations);return{context:{slot:1000},value:{err:null,accounts:options.accounts.addresses.map(address=>({lamports:address===state.row.walletSigners[0]?10000000000-Number(state.row.economics.creatorDebitLamports):address===state.row.binding.authority?2000000:2000000+Number(state.row.economics.treasuryCreditLamports)}))}};},async getSignatureStatuses(){return{value:[state.nativeTx?{confirmationStatus:'finalized',slot:state.nativeTx.slot,err:null}:null]};},async getTransaction(){return state.nativeTx;},async sendRawTransaction(){state.sends++;return state.partial.creatorSignature;}};
 export const generation={publicDescriptor:()=>({generationIdentityDigest:seed.binding.generationIdentityDigest}),assertStoreBindings(){},async assertReleaseCurrent(){}},owner={};
 export const actual={store,generation,rewardStore:{},policy:{generation:{generationId:seed.binding.generationId,baseline:{slot:1},genesisHash:seed.binding.genesisHash,deployment:{programId:seed.binding.programId,programDataSha256:seed.binding.programDataSha256,authority:seed.binding.authority}}}};
 export function requireDevnetGenerationCustodyResident(value){if(value!==owner)throw Error('Owned recording resident required');return actual;}
 export const context={connection,store};export function requireDevnetGenerationAdmission(value){if(value!==generation)throw Error('Owned recording generation required');return{context};}
 export function requireOwnedCustodyPreparationRepository(value){if(value!==store)throw Error('Owned recording repository required');return repository;}
 export function requireCustodyPreparationCommit(value,repo){if(repo!==repository||!receipts.has(value))throw Error('Actual recording commit receipt required');return structuredClone(receipts.get(value));}
 export function createCustodyPromotionLaunchCreatorPolicy(){return{async verify(){state.verifyCalls++;if(state.verifyError)throw Error('FRESH QUOTE MUST NOT BE READ');return state.proof;},async reviewUnsigned(value){state.reviews=(state.reviews||0)+1;return{request:value,metadataStatementHash:state.row.metadataStatementHash,resolved:state.row.resolved};},stop(){},async drain(){}};}
 export function requireCustodyPromotionLaunchCreatorPolicy(value){if(value!==state.proof)throw Error('Actual recording proof required');return structuredClone(state.facts);}
 export function requirePromotionLaunchTransport(){state.capacityCalls++;return{maximumAuthorityDebitLamports:'2000000'};}`);
 const redirects=['./devnet-generation-custody.mjs','./devnet-generation-admission.mjs','./postgres-store.mjs','./postgres/custody-preparations.mjs','./custody-launch-promotion-creator.mjs','./custody-launch-promotion-intake.mjs'];
 const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===moduleURL&&specifier==='./custody-launch-promotion-economics.mjs')return{url:economicsURL,shortCircuit:true};if((context.parentURL===moduleURL||context.parentURL===economicsURL)&&redirects.includes(specifier))return{url:shim,shortCircuit:true};return next(specifier,context);}});
 t.after(()=>hook.deregister());const control=await import(shim),module=await import(moduleURL),wallet=module.createCustodyPromotionLaunchWallet({custodyResident:control.owner});
 t.after(async()=>{wallet.stop();await wallet.drain();});return{...f,...control,module,wallet,row,partial,facts,registration,input:{mint:row.request.mint,preparationId:row.preparationId,policySignature:registration.policySignature}};
}

test('paid promotion consent refuses missing or expired private review bounds before a durable approval exists',async t=>{
 for(const missing of [true,false]){
  const f=await fixture(t);if(missing)delete f.state.facts.reviewExpiresAt;else f.state.facts.reviewExpiresAt=f.state.now;
  await assert.rejects(f.wallet.verifyConsent(f.input),/review|expiry|expired|bound/i);
  assert.equal(f.state.rows.size,1);assert.equal(f.state.sends,0);
 }
});

test('paid promotion consent refuses absent or foreign mint scope before reviewing or committing another original',async t=>{
 for(const missing of [true,false]){
  const f=await fixture(t),input={...f.input};if(missing)delete input.mint;else input.mint=f.pins.programId;
  await assert.rejects(f.wallet.verifyConsent(input),/mint|scope|exact|field/i);
  assert.equal(f.state.verifyCalls,0);assert.equal(f.state.inserts,0);assert.equal(f.state.rows.size,1);assert.equal(f.state.sends,0);
 }
});

function marker(f,consentId){
 const row={version:1,kind:'promotion-v3-launch-send',walletPreparationId:f.row.preparationId,binding:f.row.binding,mint:f.row.request.mint,messageHash:f.row.messageHash,wireHash:f.partial.wireHash,signature:f.partial.creatorSignature};
 row.preparationId=custodyHash(row);return{...row,maximumAuthorityDebitLamports:'2000000',...(consentId?{consentId}:{})};
}

test('paid promotion first transport refuses missing durable consent before capacity review or send',async t=>{
 const f=await fixture(t);await assert.rejects(f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId}),/consent|approval/i);
 assert.equal(f.state.capacityCalls,0);assert.equal(f.state.sends,0);assert.equal(f.state.rows.size,1);
});

test('paid promotion consent commits an immutable original-bound record and replays it after review expiry without a fresh quote',async t=>{
 const f=await fixture(t),proof=await f.wallet.verifyConsent(f.input);
 assert.match(proof.consentId,/^[a-f0-9]{64}$/);assert.equal(f.state.rows.size,2);assert.equal(f.state.inserts,1);
 const saved=f.state.rows.get(proof.consentId);assert.equal(saved.walletPreparationId,f.row.preparationId);assert.equal(saved.messageHash,f.row.messageHash);
 assert.equal(saved.signature,f.partial.creatorSignature);assert.equal(saved.policySignature,f.input.policySignature);assert.equal(saved.launchPolicyHash,f.facts.launchPolicyHash);
 f.state.now=f.state.facts.reviewExpiresAt+1;f.state.verifyError=true;
 assert.deepEqual(await f.wallet.verifyConsent(f.input),proof);assert.equal(f.state.verifyCalls,1);assert.equal(f.state.inserts,1);
 await assert.rejects(f.wallet.verifyConsent({...f.input,policySignature:bs58.encode(new Uint8Array(64).fill(4))}),/signature|consent|policy/i);
});

test('paid promotion competing consent commits converge on one exact approval while changed proofs and uncertain readback fail closed',async t=>{
 const f=await fixture(t),[a,b]=await Promise.all([f.wallet.verifyConsent(f.input),f.wallet.verifyConsent(f.input)]);
 assert.equal(a.consentId,b.consentId);assert.equal(f.state.inserts,1);assert.equal(f.state.rows.size,2);
 f.state.rows.get(a.consentId).reviewFacts.canonicalPolicy.promotion.amountTokens++;
 await assert.rejects(f.wallet.verifyConsent(f.input),/consent|policy|review|original/i);
 for(const fault of ['commitError','readbackChanged']){
  const bad=await fixture(t);bad.state[fault]=true;await assert.rejects(bad.wallet.verifyConsent(bad.input));assert.equal(bad.state.sends,0);
 }
});

test('paid promotion legacy send keys remain unchanged and cannot receive consent retroactively',async t=>{
 const f=await fixture(t),legacy=marker(f);f.state.rows.set(legacy.preparationId,legacy);
 await assert.rejects(f.wallet.verifyConsent(f.input),/legacy|consent|transport|send/i);assert.equal(f.state.verifyCalls,0);
 assert.equal((await f.wallet.recoverPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId})).status,'uncertain');
 await assert.rejects(f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId}),/legacy|consent|transport|send/i);
 assert.equal(f.state.sends,0);assert.equal(f.state.rows.size,2);
});

test('paid promotion send records consume the saved consent as a non-key field and replay only observes the original',async t=>{
 const f=await fixture(t),proof=await f.wallet.verifyConsent(f.input),originalKey=marker(f).preparationId;
 assert.match(proof.consentId,/^[a-f0-9]{64}$/);
 const sent=await f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId});assert.equal(sent.status,'submitted');
 const held=f.state.rows.get(originalKey);assert.equal(held?.preparationId,originalKey);assert.equal(held?.consentId,proof.consentId);assert.equal(f.state.sends,1);
 f.state.verifyError=true;f.state.now=f.state.facts.reviewExpiresAt+1;
 assert.equal((await f.wallet.recoverPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId})).status,'uncertain');assert.equal(f.state.sends,1);
});

test('paid promotion transport refuses expiry during pre-marker RPC review without consuming a marker or sending',async t=>{
 const f=await fixture(t);await f.wallet.verifyConsent(f.input);f.state.onSimulate=()=>{f.state.now=f.state.facts.reviewExpiresAt;};
 await assert.rejects(f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId}),/deadline|expired|consent/i);
 assert.equal(f.state.rows.has(marker(f).preparationId),false);assert.equal(f.state.sends,0);assert.equal(f.state.rows.size,2);
});

test('paid promotion transport retains its marker but refuses expiry during post-marker RPC review and only recovers',async t=>{
 const f=await fixture(t);await f.wallet.verifyConsent(f.input);f.state.onSimulate=n=>{if(n===2)f.state.now=f.state.facts.reviewExpiresAt;};
 await assert.rejects(f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId}),/deadline|expired|consent/i);
 assert(f.state.rows.has(marker(f).preparationId));assert.equal(f.state.sends,0);
 f.state.verifyError=true;assert.equal((await f.wallet.recoverPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId})).status,'uncertain');assert.equal(f.state.sends,0);
});

test('paid promotion transport refuses a delayed or uncertain final owned SQL clock receipt before dispatch',async t=>{
 for(const fault of ['delay','commit','readback']){
  const f=await fixture(t);if(fault==='delay')f.state.facts.reviewExpiresAt=f.state.now+20;
  const proof=await f.wallet.verifyConsent(f.input),sendId=marker(f).preparationId;let finalClockSeen=false;
  f.state.afterWork=async scope=>{if(scope.preparationId!==proof.consentId||!f.state.rows.has(sendId))return;finalClockSeen=true;
   if(fault==='delay')await new Promise(resolve=>setTimeout(resolve,80));
   if(fault==='commit')throw Error('SYNTHETIC FINAL CLOCK COMMIT ACK LOST');if(fault==='readback')f.state.readbackChanged=true;
  };
  await assert.rejects(f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId}));
  assert.equal(finalClockSeen,true);assert(f.state.rows.has(sendId));assert.equal(f.state.sends,0);
 }
});

test('paid promotion setup after a new wallet instance uses saved consent without a caller policy signature or fresh quote',async t=>{
 const f=await fixture(t);await f.wallet.verifyConsent(f.input);await f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId});
 const wire=decodeCustodyWire(f.partial.walletTransactionBase64),keys=[...wire.transaction.message.staticAccountKeys.map(String),...f.row.resolved.writable,...f.row.resolved.readonly];
 const pre=keys.map(()=>2000000);pre[0]=10000000000;const post=[...pre];post[0]-=Number(f.row.economics.creatorDebitLamports);post[keys.indexOf(f.row.request.registration.launchServiceFee.recipient)]+=Number(f.row.economics.treasuryCreditLamports);
 f.state.nativeTx={slot:1001,transaction:{message:wire.transaction.message,signatures:[f.partial.creatorSignature,f.partial.mintSignature]},meta:{err:null,fee:10000,preBalances:pre,postBalances:post,loadedAddresses:f.row.resolved}};
 f.wallet.stop();await f.wallet.drain();const reopened=f.module.createCustodyPromotionLaunchWallet({custodyResident:f.owner});t.after(async()=>{reopened.stop();await reopened.drain();});
 f.state.verifyError=true;f.state.now=f.state.facts.reviewExpiresAt+1;const reviews=f.state.reviews,verified=f.state.verifyCalls;
 const input={mint:f.row.request.mint,preparationId:f.row.preparationId},registered=await reopened.finalizedRegistration(input);
 assert.deepEqual(registered.registration,f.registration);assert.equal(registered.preparationId,f.row.request.preparationId);
 await assert.rejects(reopened.finalizedRegistration({...input,policySignature:f.input.policySignature}),/exact|field/i);
 await assert.rejects(reopened.finalizedRegistration({...input,policySignature:bs58.encode(new Uint8Array(64).fill(4))}),/exact|field/i);
 assert.equal(f.state.reviews,reviews);assert.equal(f.state.verifyCalls,verified);assert.equal(f.state.sends,1);
});

test('paid zero SOL wallet retains its memo and original consent while sampling only payer and authority',async t=>{
 for(const serviceRecipient of ['distinct','authority','pump-fee-recipient']){
  const f=await fixture(t,{launchLamports:'0',serviceRecipient}),proof=await f.wallet.verifyConsent(f.input);
  assert.equal((await f.wallet.submitPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId})).status,'submitted');
  assert.deepEqual(f.state.simulationAddresses,[f.row.walletSigners[0],f.row.binding.authority]);assert.equal(f.row.economics.treasuryCreditLamports,'0');
  assert.equal(f.state.rows.get(marker(f).preparationId).consentId,proof.consentId);assert.equal(f.state.sends,1);
  f.state.verifyError=true;f.state.now=f.state.facts.reviewExpiresAt+1;assert.equal((await f.wallet.verifyConsent(f.input)).consentId,proof.consentId);
  assert.equal((await f.wallet.recoverPromotion({mint:f.row.request.mint,preparationId:f.row.preparationId})).status,'uncertain');assert.equal(f.state.sends,1);
 }
});
