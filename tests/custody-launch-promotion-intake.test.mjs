import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const api=await import('../server/custody-launch-promotion-intake.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('private promotion intake refuses copied owners and injected pricing signers or loaders before caller getters',()=>{
 assert.equal(typeof api.createCustodyPromotionLaunchIntake,'function');let reads=0;
 for(const name of ['connection','store','quote','provider','sign','send','readFile','clock']){
  const input={custodyResident:{}};Object.defineProperty(input,name,{enumerable:true,get(){reads++;throw Error('CALLER LOADER');}});
  assert.throws(()=>api.createCustodyPromotionLaunchIntake(input),/exact|input|fields/i);
 }
 assert.throws(()=>api.createCustodyPromotionLaunchIntake({custodyResident:{}}),/actual|private|resident/i);assert.equal(reads,0);
});

test('promotion transport cannot be obtained from public ready flags quotes or forged original identities',async()=>{
 assert.equal(typeof api.requirePromotionLaunchTransport,'function');let reads=0;
 const resident={get config(){reads++;throw Error('CALLER CONFIG');}};
 for(const value of [null,{},Object.freeze({ready:true,paidPromotionLaunch:true}),{preparationId:'a'.repeat(64),messageHash:'b'.repeat(64)},
  {quote:{privateQuoteOwned:true},capacity:{maximumAuthorityDebitLamports:'1'}}])
  await assert.rejects(api.requirePromotionLaunchTransport(value,resident),/actual|private|promotion|transport/i);
 assert.equal(reads,0);
});

test('promotion intake projects only saved same-mint consent and leaves store-shared repositories available on stop',async()=>{
 // Logical lifecycle composition only. Scoped privileged loader substitutions
 // cannot establish an actual resident, SQL ownership or permission to launch.
 const stateURL='data:text/javascript,'+encodeURIComponent(`
 export const state={walletStops:0,sharedStops:0,drains:0,consents:[]};export const owner={};
 export const actual={generation:{assertStoreBindings(){}},policy:{generation:{}},store:{},rewardStore:{}};
 export const context={env:{SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/public/promotion.json',FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:'a'.repeat(64)}};
 export const wallet={async verifyConsent(input){if(input.mint!=='saved-mint')throw Error('Saved consent mint differs before mutation');state.consents.push(input);return{mint:'saved-mint',messageHash:'b'.repeat(64),consentId:'c'.repeat(64)};},stop(){state.walletStops++;},async drain(){state.drains++;}};
 export const shared={stop(){state.sharedStops++;},async drain(){state.drains++;}};`);
 const moduleURL=new URL('../server/custody-launch-promotion-intake.mjs?logical-lifecycle',import.meta.url).href;
 const serviceURL=new URL('../server/custody-launch-service-quote.mjs',import.meta.url).href;
 const shim=body=>'data:text/javascript,'+encodeURIComponent(`import {state,owner,actual,context,wallet,shared} from ${JSON.stringify(stateURL)};${body}`);
 const replacements=new Map([
  ['./devnet-generation-custody.mjs',shim("export function requireDevnetGenerationCustodyResident(value){if(value!==owner)throw Error('test owner required');return actual;}")],
  ['./devnet-generation-admission.mjs',shim('export const requireDevnetGenerationAdmission=()=>({context});export const verifyDevnetGenerationNativeContext=()=>{throw Error("No native read in lifecycle test");};')],
  ['./custody-launch-service-quote.mjs',shim(`export {launchServiceExact} from ${JSON.stringify(serviceURL)};export const readCustodyLaunchServicePolicy=()=>({});export const readCustodyPolicyFile=()=>({});export const createLaunchServiceQuoteProducer=()=>shared;`)],
  ['./custody-launch-promotion-quote.mjs',shim('export const createCustodyLaunchPromotionQuoteProducer=()=>shared;')],
  ['./custody-launch-wallet.mjs',shim('export const createCustodyPromotionLaunchWallet=()=>wallet;export const standardMetadataLease=()=>{throw Error("No metadata work");};')],
  ['./devnet-generation-launch-setup.mjs',shim('export const createLaunchSetupProducer=()=>shared;')],
 ]);
 const hook=registerHooks({resolve(specifier,context,next){const url=context.parentURL===moduleURL&&replacements.get(specifier);return url?{url,shortCircuit:true}:next(specifier,context);}});
 let isolated;try{isolated=await import(moduleURL);}finally{hook.deregister();}
 const {owner,state}=await import(stateURL),intake=isolated.createCustodyPromotionLaunchIntake({custodyResident:owner});
 const consent={mint:'saved-mint',preparationId:'a'.repeat(64),policySignature:'saved-signature'};
 assert.deepEqual(await intake.request('consent',consent),{mint:consent.mint,preparationId:consent.preparationId,messageHash:'b'.repeat(64),consentId:'c'.repeat(64),originalOnly:true,financialAdmission:false});
 assert.deepEqual(state.consents,[consent]);
 await assert.rejects(intake.request('consent',{...consent,mint:'foreign-mint'}),/consent|mint/i);
 assert.deepEqual(state.consents,[consent]);
 intake.stop();assert.equal(state.walletStops,1);assert.equal(state.sharedStops,0,'Stopping one optional intake must not stop store-shared repositories.');
 await assert.rejects(intake.request('config',{}),/stopped/i);await intake.drain();assert.equal(state.drains,4);
});
