import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {newLaunchAgencySelection,MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {DEFAULT_AGENCY_RULES} from '../config/agency-rules.js';
import {agencyProtocolUnits,agencyProtocolSplit,agencySelectionMask} from '../agency-mint-router-v3.js';
import {DEFAULT_SERVICE_FEES} from '../service-fees.js';
import {serviceFeeSnapshot} from '../server/service-fees.mjs';
import {launchTierAmounts} from '../launch-tier-quote.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {requireStandardAgencyPolicy,verifyStandardAgencyTerms} from '../server/custody-launch-agency.mjs';
import {requireCustodyLaunchCreatorPolicy} from '../server/custody-launch-creator-policy.mjs';
import {requireLaunchServiceQuoteMutation} from '../server/custody-launch-service-quote.mjs';
const module=await import('../server/custody-launch-promotion-policy.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return null;throw error;});
const api=()=>{assert.ok(module,'Pure optional paid promotion policy validation is required.');return module;};
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey),copy=value=>structuredClone(value);
const now=Date.parse('2026-12-15T12:00:00.000Z');
function fixture({tier='pro',market='pump-curve'}={}){
 const pins={generationId:'promotion-fixture',generationIdentityDigest:'a'.repeat(64),genesisHash:SOLANA_GENESIS.devnet,
  programId:key(11),programDataSha256:'b'.repeat(64),authority:key(12),baseLaunchServicePolicySha256:'c'.repeat(64),
  fundedMint:key(13),configuredPool:key(14),richAssetsRevision:'9',promotionPolicySha256:'d'.repeat(64),
  serviceFees:{policy:{...DEFAULT_SERVICE_FEES,proUsd:173,premierUsd:349},revision:7},
  agency:{revision:'12',promotionRecipient:key(15),protocolUnits:agencyProtocolUnits(),rules:copy(DEFAULT_AGENCY_RULES)}};
 const policy={version:1,kind:'paid-v3-launch-promotion',cluster:'devnet',genesisHash:pins.genesisHash,
  ...Object.fromEntries(['generationId','generationIdentityDigest','programId','programDataSha256','authority',
   'baseLaunchServicePolicySha256','fundedMint','configuredPool','richAssetsRevision'].map(k=>[k,pins[k]])),
  allowedTiers:['pro','premier'],promotionAgency:{...copy(pins.agency),selectedAgents:newLaunchAgencySelection({promotion:true})}};
 const amountTokens=launchTierAmounts(0.3,pins.serviceFees.policy)[tier];
 const quote={version:1,kind:'paid-v3-launch-promotion-quote',id:'launch_tier_1800000000000_0123456789abcdef',
  cluster:'devnet',genesisHash:pins.genesisHash,tier,payer:key(16),mint:key(17),fundedMint:pins.fundedMint,
  richAssetsRevision:pins.richAssetsRevision,configuredPool:pins.configuredPool,market,
  pool:market==='pump-swap'?String(canonicalPumpPoolPda(Keypair.fromSeed(new Uint8Array(32).fill(13)).publicKey,NATIVE_MINT)):null,
  bondingCurve:market==='pump-curve'?String(bondingCurvePda(Keypair.fromSeed(new Uint8Array(32).fill(13)).publicKey)):null,
  amountTokens,usd:pins.serviceFees.policy[tier==='pro'?'proUsd':'premierUsd'],tokenPriceUsd:0.3,
  serviceFeeHash:serviceFeeSnapshot({adminSettings:{serviceFees:pins.serviceFees}}).hash,promotionPolicySha256:pins.promotionPolicySha256,
  createdAt:new Date(now-1).toISOString(),expiresAt:new Date(now-1+600000).toISOString()};
 const terms={mint:quote.mint,creatorWallet:quote.payer,cluster:'devnet',feeRouterProgramId:pins.programId,
  feeRouterInitialAuthority:pins.authority,protocolSplit:agencyProtocolSplit(),
  marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:pins.agency.revision,selectedAgents:newLaunchAgencySelection({promotion:true})},
  promotion:{tier,amountTokens,fundedMint:pins.fundedMint,quoteId:quote.id}};
 return {pins,policy,terms,quote,now};
}
const validate=f=>api().validateCustodyLaunchPromotionTerms(f);

test('optional promotion references remain default off and require exact explicit Devnet selection without opening files',()=>{
 const read=api().promotionLaunchPolicyReferences;
 assert.equal(read({}).enabled,false);assert.equal(read({SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta'}).enabled,false);
 const env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',
  FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/funded-devnet-generation/promotion.json',FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:'e'.repeat(64)};
 assert.equal(read(env).enabled,true);
 for(const change of [{FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:true},{FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'TRUE'},
  {SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'/run/../policy'},
  {FUNDED_LAUNCH_PROMOTION_POLICY_SHA256:'E'.repeat(64)},{FUNDED_LAUNCH_PROMOTION_POLICY_FILE:'C:/policy'}])assert.throws(()=>read({...env,...change}));
});

test('promotion validation rejects nested accessors symbols sparse arrays and injected authority before getters',()=>{
 let reads=0;const accessor=(object,name)=>Object.defineProperty(object,name,{enumerable:true,get(){reads++;throw Error('getter executed');}});
 const f=fixture();accessor(f.pins.serviceFees.policy,'proUsd');assert.throws(()=>validate(f),/data|accessor|plain|descriptor/i);
 const p=fixture();accessor(p.policy.promotionAgency.rules,'marketCapUsd');assert.throws(()=>api().validateCustodyLaunchPromotionPolicy(p.policy,p.pins),/data|accessor|plain|descriptor/i);
 const q=fixture();accessor(q.quote,'amountTokens');assert.throws(()=>validate(q),/data|accessor|plain|descriptor/i);
 const t=fixture();accessor(t.terms.promotion,'tier');assert.throws(()=>validate(t),/data|accessor|plain|descriptor/i);
 const env={};accessor(env,'FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED');assert.throws(()=>api().promotionLaunchPolicyReferences(env),/data|accessor|plain|descriptor/i);
 const extra=fixture();accessor(extra,'sign');assert.throws(()=>validate(extra),/data|accessor|plain|descriptor|exact/i);
 const symbol=fixture();symbol.policy[Symbol('override')]=true;assert.throws(()=>validate(symbol),/data|exact|field/i);
 const sparse=fixture();delete sparse.policy.allowedTiers[0];assert.throws(()=>validate(sparse),/data|array|sparse|descriptor/i);
 assert.equal(reads,0);
});

test('promotion policy pins generation deployment base policy current RICH revision and current agency without inventing prices',()=>{
 const f=fixture(),facts=api().validateCustodyLaunchPromotionPolicy(f.policy,f.pins);
 assert.equal(facts.selectedMask,7);assert.deepEqual(facts.serviceFees,f.pins.serviceFees);
 assert.equal(facts.serviceFeeHash,f.quote.serviceFeeHash);
 for(const name of ['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority',
  'baseLaunchServicePolicySha256','fundedMint','configuredPool','richAssetsRevision']){
  const g=fixture();g.policy[name]=name.endsWith('Sha256')||name==='generationIdentityDigest'?'f'.repeat(64):name==='richAssetsRevision'?'10':key(90);
  assert.throws(()=>api().validateCustodyLaunchPromotionPolicy(g.policy,g.pins));
 }
 for(const mutate of [g=>g.policy.promotionAgency.revision='13',g=>g.policy.promotionAgency.promotionRecipient=key(90),
  g=>g.policy.promotionAgency.rules.promotionIntervalSeconds+=1,g=>g.policy.promotionAgency.protocolUnits[0]+=1,
  g=>g.policy.promotionAgency.selectedAgents=newLaunchAgencySelection(),g=>g.policy.allowedTiers=['premier','pro'],
  g=>g.policy.allowedTiers=['boost'],g=>g.policy.allowedTiers=['pro','pro'],g=>g.policy.allowedTiers=[]]){
  const g=fixture();mutate(g);assert.throws(()=>api().validateCustodyLaunchPromotionPolicy(g.policy,g.pins));
 }
 const onlyPro=fixture();onlyPro.policy.allowedTiers=['pro'];assert.equal(api().validateCustodyLaunchPromotionPolicy(onlyPro.policy,onlyPro.pins).selectedMask,7);
});

test('exact Pro and Premier private projections use captured fee rounding and distinct configured versus observed markets',()=>{
 for(const tier of ['pro','premier'])for(const market of ['pump-curve','pump-swap']){
  const f=fixture({tier,market}),result=validate(f);assert.equal(result.amountTokens,launchTierAmounts(0.3,f.pins.serviceFees.policy)[tier]);
  assert.equal(result.usd,f.quote.usd);assert.equal(result.mint,f.terms.mint);
  for(const flag of ['financialAdmission','signingAllowed','transportAllowed','sourceAdmission','activationAuthorized'])assert.equal(result[flag],false);
 }
 const migrated=fixture({market:'pump-swap'});migrated.quote.bondingCurve=String(bondingCurvePda(Keypair.fromSeed(new Uint8Array(32).fill(13)).publicKey));
 assert.equal(validate(migrated).amountTokens,migrated.quote.amountTokens);
});

test('promotion quote rejects legacy public shape wrong new mint payer policy asset market and fee projections',()=>{
 for(const mutate of [f=>delete f.quote.mint,f=>f.quote.mint=key(90),f=>f.quote.payer=key(90),
  f=>f.quote.promotionPolicySha256='f'.repeat(64),f=>f.quote.serviceFeeHash='f'.repeat(64),f=>f.quote.fundedMint=key(90),
  f=>f.quote.richAssetsRevision='10',f=>f.quote.configuredPool=key(90),f=>f.quote.cluster='mainnet-beta',
  f=>f.quote.genesisHash=SOLANA_GENESIS['mainnet-beta'],f=>f.quote.kind='launch_tier',f=>f.quote.id='public-quote',
  f=>f.quote.amountTokens-=1,f=>f.quote.usd=DEFAULT_SERVICE_FEES.proUsd,f=>f.quote.tokenPriceUsd='0.3',
  f=>f.quote.pool=key(90),f=>f.quote.bondingCurve=key(90),f=>f.quote.market='indexed',
  f=>f.quote.discount=1,f=>f.quote.boost=true,f=>f.quote.override=true]){
  const f=fixture();mutate(f);assert.throws(()=>validate(f));
 }
 const swap=fixture({market:'pump-swap'});swap.quote.pool=key(90);assert.throws(()=>validate(swap));
 const curve=fixture({market:'pump-swap'});curve.quote.bondingCurve=key(90);assert.throws(()=>validate(curve));
});

test('promotion policy requires an explicit captured service-fee revision instead of adopting snapshot defaults',()=>{
 for(const revision of [null,-1,0.5,'7']){const f=fixture();f.pins.serviceFees.revision=revision;
  assert.throws(()=>api().validateCustodyLaunchPromotionPolicy(f.policy,f.pins),/revision|integer|data/i);}
});

test('promotion terms require the exact approved three-agent split tier and burn quote without changing Standard agency',()=>{
 for(const mutate of [f=>f.terms.cluster='mainnet-beta',f=>f.terms.feeRouterProgramId=key(90),f=>f.terms.feeRouterInitialAuthority=key(90),
  f=>f.terms.protocolSplit.agencyPercent+=1,f=>f.terms.marketingAgency.selectedAgents=newLaunchAgencySelection(),
  f=>f.terms.marketingAgency.configRevision='13',f=>f.terms.promotion.tier='standard',f=>f.terms.promotion.amountTokens+=1,
  f=>f.terms.promotion.fundedMint=key(90),f=>f.terms.promotion.quoteId='replacement',f=>f.terms.promotion.discount=1]){
  const f=fixture();mutate(f);assert.throws(()=>validate(f));
 }
 const standard={...copy(fixture().pins.agency),selectedAgents:newLaunchAgencySelection()},before=JSON.stringify(standard);
 assert.deepEqual(requireStandardAgencyPolicy(standard),standard);assert.equal(agencySelectionMask(standard.selectedAgents),6);
 assert.throws(()=>requireStandardAgencyPolicy(fixture().policy.promotionAgency),/Standard.*selection|pinned Standard/i);
 verifyStandardAgencyTerms({marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:standard.revision,selectedAgents:standard.selectedAgents},protocolSplit:agencyProtocolSplit()},standard);
 validate(fixture());assert.equal(JSON.stringify(standard),before);assert.deepEqual(requireStandardAgencyPolicy(standard),standard);
});

test('promotion quote preserves the existing exact 600000ms lifetime and refuses expiration future creation and noncanonical values',()=>{
 for(const mutate of [f=>f.quote.expiresAt=new Date(Date.parse(f.quote.createdAt)+600001).toISOString(),
  f=>f.now=Date.parse(f.quote.expiresAt),f=>f.now=Date.parse(f.quote.createdAt)-1,f=>f.now=NaN,
  f=>f.quote.createdAt='invalid',f=>f.quote.expiresAt='invalid']){const f=fixture();mutate(f);assert.throws(()=>validate(f));}
 const f=fixture();f.now=Date.parse(f.quote.createdAt);assert.equal(validate(f).amountTokens,f.quote.amountTokens);
});

test('pure promotion facts remain detached data and cannot forge private creator consent or SQL quote provenance',()=>{
 const f=fixture(),before=JSON.stringify(f),facts=api().validateCustodyLaunchPromotionPolicy(f.policy,f.pins),result=validate(f);
 assert.equal(JSON.stringify(f),before);
 assert.notEqual(facts.serviceFees,f.pins.serviceFees);
 for(const value of [facts,result,copy(result)])assert.throws(()=>requireCustodyLaunchCreatorPolicy(value,{}),/actual private creator consent/i);
 assert.throws(()=>requireLaunchServiceQuoteMutation(()=>({row:result})),/actual private/i);
 const forged=fixture();forged.policy.promotionAgency.rules.marketCapUsd=[2,3];assert.throws(()=>validate(forged));
});
