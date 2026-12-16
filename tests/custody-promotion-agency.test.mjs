import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {agencyCategoryTargets,agencyDiscriminator,deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {directedGrossUnits} from '../mint-router-v3.js';
import {encodeAgencyRules} from '../agency-rules-v3.js';
import {verifyStandardAgencyTerms} from '../server/custody-launch-agency.mjs';
import bs58 from 'bs58';
import {launchTierAmounts} from '../launch-tier-quote.js';
const api=await import('../server/custody-promotion-agency.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

async function fixture(t,{tier='pro',launchLamports='20000000'}={}){
 const f=custodyPromotionBuildFixture(t,{launchLamports}),quote=f.options.promotionQuote;f.options.input.promotionTier=quote.tier=tier;
 quote.amountTokens=launchTierAmounts(quote.tokenPriceUsd,f.pins.serviceFees.policy)[tier];quote.usd=f.pins.serviceFees.policy[tier==='pro'?'proUsd':'premierUsd'];
 f.options.nativeQuote.burnBaseUnits=f.options.reviewedCost.promotionBurnBaseUnits=String(BigInt(quote.amountTokens)*10n**BigInt(f.options.nativeQuote.tokenDecimals));
 const built=await buildCustodyPromotionLaunchTransaction(f.options);built.transaction.sign([f.payer,f.mint]);
 const record={...built.registration,signature:bs58.encode(built.transaction.signatures[0])},terms=canonicalLaunchPolicy(record),pin=structuredClone(f.policy.promotionAgency),policy=deriveAgencyPolicyV3(terms.feeRouterProgramId,terms.mint),data=Buffer.alloc(663),settled='100000000';
 agencyDiscriminator('MintAgencyPolicyV3').copy(data);[terms.mint,terms.creatorWallet,terms.feeRouterInitialAuthority].forEach((key,n)=>new PublicKey(key).toBuffer().copy(data,8+n*32));
 pin.protocolUnits.forEach((value,n)=>data.writeUInt32LE(value,104+n*4));data.writeBigUInt64LE(BigInt(settled),132);agencyCategoryTargets(settled,pin.protocolUnits).forEach((value,n)=>data.writeBigUInt64LE(value,140+n*8));
 directedGrossUnits(terms).forEach((value,n)=>data.writeUInt32LE(value,268+n*4));data[304]=7;new PublicKey(pin.promotionRecipient).toBuffer().copy(data,342);data.writeBigUInt64LE(BigInt(pin.revision),374);data[382]=policy.bump;encodeAgencyRules(pin.rules).copy(data,623);
 return{...f,terms,pin,account:{owner:new PublicKey(terms.feeRouterProgramId),executable:false,lamports:2000000,data}};
}

test('pure captured paid agency terms accept complete SDK pro premier and zero SOL originals without current pricing',async t=>{
 assert.equal(typeof api.verifyPromotionAgencyTerms,'function');
 for(const tier of ['pro','premier'])for(const launchLamports of ['0','20000000']){
  const f=await fixture(t,{tier,launchLamports});assert.equal(api.verifyPromotionAgencyTerms(f.terms,f.pin),undefined);assert.throws(()=>verifyStandardAgencyTerms(f.terms,f.pin));
  assert.equal(f.terms.launchServiceFee.amountLamports,launchLamports);assert(f.terms.promotion.amountTokens>0);assert.equal(f.terms.transaction.length>64,true);
 }
});

test('pure paid agency terms reject Standard mixing extra fields altered economics and accessors without invocation',async t=>{
 assert.equal(typeof api.verifyPromotionAgencyTerms,'function');const f=await fixture(t);
 for(const fault of ['standard','extra','agents','split','revision','rules','burn-zero','burn-id','burn-extra','burn-new-mint','service-negative','service-extra','service-payer','mint-router','developer','x-share']){
  const terms=structuredClone(f.terms),pin=structuredClone(f.pin);
  if(fault==='standard')delete terms.promotion;if(fault==='extra')terms.verified=true;if(fault==='agents')pin.selectedAgents.pop();
  if(fault==='split')terms.protocolSplit.agencyPercent=0;if(fault==='revision')terms.marketingAgency.configRevision='99';if(fault==='rules')pin.rules.promotionIntervalSeconds=0;
  if(fault==='burn-zero')terms.promotion.amountTokens=0;if(fault==='burn-id')terms.promotion.quoteId='changed';if(fault==='burn-extra')terms.promotion.burnSignature=terms.transaction;
  if(fault==='burn-new-mint')terms.promotion.fundedMint=terms.mint;if(fault==='service-payer')terms.launchServiceFee.recipient=terms.creatorWallet;
  if(fault==='service-negative')terms.launchServiceFee.amountLamports='-1';if(fault==='service-extra')terms.launchServiceFee.paid=true;if(fault==='mint-router')terms.feeRouter=terms.mint;
  if(fault==='developer')terms.developerLockSeconds=86400;if(fault==='x-share'){terms.solClaimPercent=1;terms.holderAirdropPercent--;}
  assert.throws(()=>api.verifyPromotionAgencyTerms(terms,pin),undefined,fault);
 }
 let calls=0;const terms=structuredClone(f.terms),pin=structuredClone(f.pin);Object.defineProperty(terms.promotion,'amountTokens',{enumerable:true,get(){calls++;throw Error('CALLER AMOUNT');}});assert.throws(()=>api.verifyPromotionAgencyTerms(terms,pin),/accessor|data/i);
 Object.defineProperty(pin,'revision',{enumerable:true,get(){calls++;throw Error('CALLER PIN');}});assert.throws(()=>api.verifyPromotionAgencyTerms(f.terms,pin),/accessor|data/i);assert.equal(calls,0);
});

test('pure paid agency native codec proves mask seven captured carry rules and counters with zero credit lineage',async t=>{
 assert.equal(typeof api.verifyPromotionAgencyMint,'function');const f=await fixture(t),policy=api.verifyPromotionAgencyMint(f.account,f.terms,f.pin);
 assert.equal(policy.selectedMask,7);assert.equal(policy.allocationModel,'carry');assert.equal(String(policy.configRevision),f.pin.revision);assert.equal(policy.promotionRecipient,f.pin.promotionRecipient);assert.equal(policy.settledLamports,100000000n);
 assert.deepEqual(policy.rules,{...f.pin.rules,source:'on-chain-snapshot'});assert.equal(policy.agentSpent.reduce((a,b)=>a+b,0n),policy.withdrawnLamports[7]);
});

test('pure paid agency native codec refuses changed owner layout selection revision rules releases and credit grants',async t=>{
 assert.equal(typeof api.verifyPromotionAgencyMint,'function');const f=await fixture(t);
 for(const fault of ['owner','executable','layout','mask','revision','recipient','rules','paid','withdrawn','directed','spent','credit-base','boundary']){
  const account={...f.account,data:Buffer.from(f.account.data)};
  if(fault==='owner')account.owner=new PublicKey(f.terms.mint);if(fault==='executable')account.executable=true;if(fault==='layout')account.data=account.data.subarray(0,423);
  if(fault==='mask')account.data[304]=6;if(fault==='revision')account.data.writeBigUInt64LE(99n,374);if(fault==='recipient')new PublicKey(f.terms.mint).toBuffer().copy(account.data,342);
  if(fault==='rules')account.data[631]^=1;if(fault==='paid')account.data.writeBigUInt64LE(1n,140);if(fault==='withdrawn')account.data.writeBigUInt64LE(100000001n,204);
  if(fault==='directed')account.data.writeBigUInt64LE(1n,280);if(fault==='spent')account.data.writeBigUInt64LE(1n,305);if(fault==='credit-base')account.data.writeBigUInt64LE(1n,447);
  if(fault==='boundary')account.data.writeBigUInt64LE(1n,383);
  assert.throws(()=>api.verifyPromotionAgencyMint(account,f.terms,f.pin),undefined,fault);
 }
 let calls=0;const account={...f.account};Object.defineProperty(account,'data',{enumerable:true,get(){calls++;throw Error('CALLER ACCOUNT');}});assert.throws(()=>api.verifyPromotionAgencyMint(account,f.terms,f.pin));assert.equal(calls,0);
});
