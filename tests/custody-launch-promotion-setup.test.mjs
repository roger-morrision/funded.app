import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {custodyHash} from '../server/custody-native-costs.mjs';
import {formatPromotionPolicyConsent} from '../server/custody-launch-promotion-consent-public.mjs';
const api=await import('../server/custody-launch-promotion-setup.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
async function fixture(t){
 const f=custodyPromotionBuildFixture(t),{promotionQuote:quote,nativeQuote}=f.options;
 const built=await buildCustodyPromotionLaunchTransaction(f.options),wire=built.transaction,table=f.state.table,message=wire.message;wire.sign([f.payer,f.mint]);
 const lookup=message.addressTableLookups[0],loadedAddresses={writable:lookup.writableIndexes.map(n=>table.state.addresses[n]),readonly:lookup.readonlyIndexes.map(n=>table.state.addresses[n])};
 const keys=[...message.staticAccountKeys,...loadedAddresses.writable,...loadedAddresses.readonly].map(String),index=keys.indexOf(String(f.richAta));
 const amount=BigInt(nativeQuote.burnBaseUnits),pre=amount+100n,balance=n=>({accountIndex:index,mint:String(f.fundedMint),owner:String(f.payer.publicKey),programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount:String(n),decimals:6}});
 const tx={slot:1001,blockTime:Math.floor(Date.parse(quote.createdAt)/1000)+1,transaction:{message,signatures:wire.signatures.map(s=>bs58.encode(s))},meta:{loadedAddresses,err:null,preTokenBalances:[balance(pre)],postTokenBalances:[balance(pre-amount)],innerInstructions:[]}};
 const record=structuredClone(built.registration);record.signature=record.pumpFeeRoute.transaction=tx.transaction.signatures[0];record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),f.payer.secretKey));
 const terms=canonicalLaunchPolicy(record);
 return{...f,tx,terms,record,wire,quote,nativeQuote,resign(){wire.sign([f.payer,f.mint]);tx.transaction.signatures=wire.signatures.map(s=>bs58.encode(s));}};
}
function verify(input){assert.equal(typeof api.verifyPromotionBurnReceipt,'function');return api.verifyPromotionBurnReceipt(input);}
function retained(f){
 const binding={generationId:f.pins.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:f.pins.genesisHash,programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority},walletPreparationId='c'.repeat(64);
 // Pure public projection fixture only, not an owned private consent receipt.
 const consent={version:1,kind:'promotion-v3-launch-consent',binding,walletPreparationId,mint:f.record.mint,creator:f.record.creatorWallet,messageHash:custodyHash(Buffer.from(f.wire.message.serialize())),wireHash:custodyHash(Buffer.from(f.wire.serialize())),reviewHash:'d'.repeat(64),launchPolicyHash:custodyHash(f.terms),policyStatement:f.record.policyStatement,policySignature:f.record.policySignature,signature:f.record.signature,reviewExpiresAt:Date.parse(f.quote.expiresAt)-30000,reviewFacts:{},preparationId:custodyHash({kind:'promotion-v3-launch-consent',walletPreparationId}),createdAt:f.quote.createdAt};
 return{binding:{...binding,runtimeReleaseDigest:'e'.repeat(64)},quote:f.quote,nativeQuote:f.nativeQuote,promotionPolicy:f.policy,serviceFees:f.pins.serviceFees,baseLaunchServicePolicySha256:f.pins.baseLaunchServicePolicySha256,policyConsent:formatPromotionPolicyConsent({consent,record:f.record,transaction:f.tx,binding})};
}

test('promotion burn reinspection proves exact signed v0 legacy units without claiming observed historical mint supply',async t=>{
 const f=await fixture(t),receipt=verify({transaction:f.tx,terms:f.terms});
 assert.equal(receipt.amountBaseUnits,f.nativeQuote.burnBaseUnits);assert.equal(receipt.beforeBaseUnits, String(BigInt(f.nativeQuote.burnBaseUnits)+100n));assert.equal(receipt.afterBaseUnits,'100');
 assert.equal(receipt.supplyReduction,'legacy-spl-burn-checked-program-semantics');assert.equal(receipt.atomicWithPumpLaunch,true);
 assert.equal(receipt.financialAdmission,false);assert(!Object.hasOwn(receipt,'supplyBefore'));assert(!Object.hasOwn(receipt,'supplyAfter'));
});

test('promotion receipt retains the captured quote after expiry and rechecks the original native window without current repricing',async t=>{
 const f=await fixture(t),base=verify({transaction:f.tx,terms:f.terms}),receipt={...base,...retained(f)};
 // Current wall time is deliberately irrelevant: only the immutable native
 // transaction's timestamp is tested against the owned captured quote window.
 t.mock.method(Date,'now',()=>Date.parse(f.quote.expiresAt)+86400000);
 assert.deepEqual(verify({transaction:f.tx,terms:f.terms,receipt,record:f.record}),receipt);
 f.tx.blockTime=Math.floor(Date.parse(f.quote.expiresAt)/1000)+31;
 assert.throws(()=>verify({transaction:f.tx,terms:f.terms,receipt,record:f.record}));
});

test('promotion burn refuses altered units ATA owner signatures missing balance proof and duplicate native burn',async t=>{
 const changes=[f=>{f.tx.meta.postTokenBalances[0].uiTokenAmount.amount='101';},f=>{f.tx.meta.preTokenBalances[0].owner=String(f.mint.publicKey);},f=>{f.tx.meta.postTokenBalances=[];},f=>{f.tx.meta.postTokenBalances[0].programId=String(PublicKey.default);},f=>{f.tx.transaction.signatures[1]=f.tx.transaction.signatures[0];},f=>{f.tx.transaction.message.compiledInstructions.push(f.tx.transaction.message.compiledInstructions[0]);},f=>{f.tx.meta.err={InstructionError:[0,'invalid']};},f=>{f.terms.promotion.amountTokens++;}];
 for(const change of changes){const f=await fixture(t);change(f);assert.throws(()=>verify({transaction:f.tx,terms:f.terms}));}
});

test('promotion receipt refuses quote IDs raw decimals and quote policy mismatches while plain data grants no private eligibility',async t=>{
 for(const change of [r=>{r.quote.id+='0';},r=>{r.nativeQuote.tokenDecimals++;},r=>{r.binding.programDataSha256='f'.repeat(64);},r=>{r.promotionPolicy.promotionAgency.selectedAgents.pop();}]){
  const f=await fixture(t),receipt={...verify({transaction:f.tx,terms:f.terms}),...structuredClone(retained(f))};change(receipt);assert.throws(()=>verify({transaction:f.tx,terms:f.terms,receipt,record:f.record}));
 }
 assert.equal(api.hasPromotionSetupEligibility?.({promotionAgency:true}),false);
 assert.throws(()=>api.requirePromotionSetupEligibility({promotionAgency:true},{context:{},mint:'x',setupId:'a'.repeat(64)}));
});

test('promotion burn reinspection accepts the complete SDK packet and refuses a second signed burn or inner ATA mutation',async t=>{
 const f=await fixture(t),{wire,tx,terms}=f,base=verify({transaction:tx,terms}),receipt={...base,...retained(f)};
 const keys=[...wire.message.staticAccountKeys,...tx.meta.loadedAddresses.writable,...tx.meta.loadedAddresses.readonly].map(String),index=keys.indexOf(String(f.richAta));
 assert.deepEqual(verify({transaction:tx,terms,receipt,record:f.record}),receipt);
 tx.meta.innerInstructions=[{index:1,instructions:[{programIdIndex:wire.message.compiledInstructions[0].programIdIndex,accounts:[index],data:'1'}]}];
 assert.throws(()=>verify({transaction:tx,terms}),/inner RICH/);
 tx.meta.innerInstructions=[];wire.message.compiledInstructions.push(wire.message.compiledInstructions[0]);wire.sign([f.payer,f.mint]);tx.transaction.signatures=wire.signatures.map(s=>bs58.encode(s));
 assert.throws(()=>verify({transaction:tx,terms}),/Exactly one/);
});

test('promotion native receipt refuses data accessors and hidden receipt fields without invoking them',async t=>{
 const f=await fixture(t);let reads=0;
 const terms={...f.terms};Object.defineProperty(terms,'promotion',{enumerable:true,get(){reads++;throw Error('caller claim');}});
 assert.throws(()=>verify({transaction:f.tx,terms}),/accessors/);assert.equal(reads,0);
 const receipt={...verify({transaction:f.tx,terms:f.terms}),...retained(f)};Object.defineProperty(receipt,'hidden',{value:true});
 assert.throws(()=>verify({transaction:f.tx,terms:f.terms,receipt,record:f.record}));
});

test('promotion native receipt refuses mismatched loaded-address counts and out-of-range signed instruction indices',async t=>{
 const extra=await fixture(t);extra.tx.meta.loadedAddresses.readonly.push(Keypair.fromSeed(new Uint8Array(32).fill(94)).publicKey);
 assert.throws(()=>verify({transaction:extra.tx,terms:extra.terms}),/lookup|indices|resolution/i);
 const bad=await fixture(t);bad.tx.transaction.message.compiledInstructions[1].programIdIndex=255;bad.resign();
 assert.throws(()=>verify({transaction:bad.tx,terms:bad.terms}),/indices/i);
});
