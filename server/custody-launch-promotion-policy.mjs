// Pure projected-data checks only. The actual context adapter must separately
// read the root-owned readonly policy with its byte pin, obtain current native
// asset/agency/price facts and an owned SQL quote. No value here is a grant.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {newLaunchAgencySelection,MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {validateAgencyRules} from '../config/agency-rules.js';
import {agencyProtocolUnits,agencyProtocolSplit,agencySelectionMask} from '../agency-mint-router-v3.js';
import {DEFAULT_SERVICE_FEES} from '../service-fees.js';
import {serviceFeeSnapshot} from './service-fees.mjs';
import {launchTierAmounts} from '../launch-tier-quote.js';
import {SOLANA_GENESIS} from '../solana-network.js';

const denied=Object.freeze({financialAdmission:false,signingAllowed:false,transportAllowed:false,sourceAdmission:false,activationAuthorized:false});
const bindingFields=['generationId','generationIdentityDigest','programId','programDataSha256','authority',
 'baseLaunchServicePolicySha256','fundedMint','configuredPool','richAssetsRevision'];
const policyFields=['version','kind','cluster','genesisHash',...bindingFields,'allowedTiers','promotionAgency'];
const pinFields=['genesisHash',...bindingFields,'promotionPolicySha256','serviceFees','agency'];
const agencyFields=['revision','promotionRecipient','protocolUnits','rules'];
const tiers=['pro','premier'];
function snapshot(input){
 let nodes=0;const ancestors=new Set();
 const copy=(value,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded plain promotion data required.');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='string'){assert(value.length<16384,'Bounded promotion data string required.');return value;}
  if(typeof value==='number'){assert(Number.isFinite(value),'Finite promotion data number required.');return value;}
  const array=Array.isArray(value);
  assert(value&&typeof value==='object'&&Object.getPrototypeOf(value)===(array?Array.prototype:Object.prototype)&&!ancestors.has(value),'Plain acyclic promotion data required.');
  ancestors.add(value);const descriptors=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(descriptors);
  assert(names.length<=200,'Bounded promotion data fields required.');let result;
  if(array){
   const length=descriptors.length.value;assert(names.length===length+1,'Dense promotion data array required.');
   result=Array.from({length},(_,i)=>{const d=descriptors[i];assert(d?.enumerable&&Object.hasOwn(d,'value'),'Promotion data accessors/sparse arrays refused.');return copy(d.value,depth+1);});
  }else result=Object.fromEntries(names.map(name=>{const d=descriptors[name];assert(typeof name==='string'&&d.enumerable&&Object.hasOwn(d,'value'),'Promotion data accessors/symbols refused.');return[name,copy(d.value,depth+1)];}));
  ancestors.delete(value);return result;
 };return copy(input);
}
function exact(value,names){assert(value&&Object.getPrototypeOf(value)===Object.prototype&&Reflect.ownKeys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name)),'Exact promotion projection fields required.');return value;}
function key(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical nondefault promotion public key required.');return value;}
function sha(value){assert(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),'Exact lowercase promotion policy digest required.');}
function revision(value){assert(typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)&&BigInt(value)<=0xffffffffffffffffn,'Canonical positive promotion u64 revision required.');}
function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}

export function promotionLaunchPolicyReferences(env={}){
 assert(env&&Object.getPrototypeOf(env)===Object.prototype,'Plain promotion environment data required.');
 const names=['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'];
 const descriptors=Object.getOwnPropertyDescriptors(env),data={};
 for(const name of names){const d=descriptors[name];if(d){assert(d.enumerable&&Object.hasOwn(d,'value'),'Promotion environment data accessors refused.');data[name]=d.value;}}
 const flag=data.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED;
 assert(flag===undefined||flag==='false'||flag==='true','Promotion launch flag requires literal true or false.');
 const enabled=flag==='true',path=data.FUNDED_LAUNCH_PROMOTION_POLICY_FILE,digest=data.FUNDED_LAUNCH_PROMOTION_POLICY_SHA256;
 if(!enabled&&path===undefined&&digest===undefined)return Object.freeze({enabled:false,...denied});
 assert(data.SOLANA_CLUSTER==='devnet'&&data.VITE_SOLANA_CLUSTER==='devnet','Promotion policy references require explicit Devnet configuration.');
 assert(typeof path==='string'&&path.startsWith('/')&&!/[\\\0\r\n]/.test(path)&&path.split('/').slice(1).every(part=>part&&part!=='.'&&part!=='..'),'Canonical absolute Linux promotion policy path required.');sha(digest);
 return Object.freeze({enabled,policyFile:path,policySha256:digest,policyFileVerified:false,...denied});
}

function validatePolicy(value,pins){
 exact(value,policyFields);exact(pins,pinFields);
 assert(value.version===1&&value.kind==='paid-v3-launch-promotion'&&value.cluster==='devnet'
  &&value.genesisHash===SOLANA_GENESIS.devnet&&pins.genesisHash===SOLANA_GENESIS.devnet,'Explicit Devnet promotion policy identity required.');
 assert(typeof pins.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(pins.generationId),'Canonical promotion generation required.');
 for(const name of ['generationIdentityDigest','programDataSha256','baseLaunchServicePolicySha256','promotionPolicySha256'])sha(pins[name]);
 for(const name of ['programId','authority','fundedMint','configuredPool'])key(pins[name]);revision(pins.richAssetsRevision);
 for(const name of bindingFields)assert.equal(value[name],pins[name],'Promotion policy current generation/deployment/assets/base-policy pin differs.');
 assert(Array.isArray(value.allowedTiers)&&value.allowedTiers.length>0&&same(value.allowedTiers,tiers.filter(tier=>value.allowedTiers.includes(tier))),'Canonical paid Pro/Premier tier subset required.');
 const current=exact(pins.agency,agencyFields);exact(current.rules,['marketCapUsd','communityWindowSeconds','promotionIntervalSeconds']);
 revision(current.revision);key(current.promotionRecipient);
 assert(same(current.protocolUnits,agencyProtocolUnits()),'Promotion current agency allocation differs.');
 const rules=validateAgencyRules(current.rules),selectedAgents=newLaunchAgencySelection({promotion:true});
 const agency={revision:current.revision,promotionRecipient:current.promotionRecipient,protocolUnits:agencyProtocolUnits(),rules,selectedAgents};
 assert(same(value.promotionAgency,agency)&&agencySelectionMask(selectedAgents)===7,'Promotion current agency revision/recipient/rules/three-agent selection differs.');
 exact(pins.serviceFees,['policy','revision']);exact(pins.serviceFees.policy,Object.keys(DEFAULT_SERVICE_FEES));
 assert(Number.isSafeInteger(pins.serviceFees.revision)&&pins.serviceFees.revision>=0,'Explicit captured promotion service-fee revision required.');
 const fees=serviceFeeSnapshot({adminSettings:{serviceFees:pins.serviceFees}});
 return {policy:value,serviceFees:{policy:fees.policy,revision:fees.revision},serviceFeeHash:fees.hash,
  promotionPolicySha256:pins.promotionPolicySha256,selectedMask:7,...denied};
}
export function validateCustodyLaunchPromotionPolicy(value,pins){const data=snapshot({value,pins});return freeze(validatePolicy(data.value,data.pins));}

export function validateCustodyLaunchPromotionTerms(input){
 const data=exact(snapshot(input),['terms','policy','pins','quote','now']),facts=validatePolicy(data.policy,data.pins),p=facts.policy;
 const t=exact(data.terms,['mint','creatorWallet','cluster','feeRouterProgramId','feeRouterInitialAuthority','protocolSplit','marketingAgency','promotion']);
 const q=exact(data.quote,['version','kind','id','cluster','genesisHash','tier','payer','mint','fundedMint','richAssetsRevision','configuredPool',
  'market','pool','bondingCurve','amountTokens','usd','tokenPriceUsd','serviceFeeHash','promotionPolicySha256','createdAt','expiresAt']);
 key(t.mint);key(t.creatorWallet);assert.notEqual(t.mint,p.fundedMint,'A new promotion launch mint cannot be the existing RICH mint.');
 assert(t.cluster==='devnet'&&t.feeRouterProgramId===p.programId&&t.feeRouterInitialAuthority===p.authority,'Promotion creator terms deployment/network differs.');
 assert(same(t.protocolSplit,agencyProtocolSplit(p.promotionAgency.protocolUnits))
  &&same(t.marketingAgency,{version:MARKETING_AGENCY_POLICY.version,configRevision:p.promotionAgency.revision,selectedAgents:p.promotionAgency.selectedAgents}),'Promotion creator agency terms differ.');
 exact(t.promotion,['tier','amountTokens','fundedMint','quoteId']);
 assert(q.version===1&&q.kind==='paid-v3-launch-promotion-quote'&&typeof q.id==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(q.id),'Exact private promotion quote projection required.');
 assert(q.cluster==='devnet'&&q.genesisHash===p.genesisHash&&q.payer===t.creatorWallet&&q.mint===t.mint,'Promotion quote new launch mint/payer/network differs.');
 assert(q.promotionPolicySha256===facts.promotionPolicySha256&&q.serviceFeeHash===facts.serviceFeeHash,'Promotion quote captured policy/fee digest differs.');
 assert(q.fundedMint===p.fundedMint&&q.richAssetsRevision===p.richAssetsRevision&&q.configuredPool===p.configuredPool,'Promotion quote configured RICH asset pins differ.');
 assert(p.allowedTiers.includes(q.tier)&&typeof q.tokenPriceUsd==='number'&&Number.isFinite(q.tokenPriceUsd)&&q.tokenPriceUsd>0,'Approved paid promotion tier and positive price required.');
 const amountTokens=launchTierAmounts(q.tokenPriceUsd,facts.serviceFees.policy)[q.tier],usd=facts.serviceFees.policy[q.tier==='pro'?'proUsd':'premierUsd'];
 assert(q.amountTokens===amountTokens&&q.usd===usd&&same(t.promotion,{tier:q.tier,amountTokens,fundedMint:p.fundedMint,quoteId:q.id}),'Promotion captured tier price/rounding or creator burn terms differ.');
 // configuredPool is the current configured asset reference; these separate
 // observations are canonical addresses only, never a native market proof.
 const mint=new PublicKey(p.fundedMint),curve=String(bondingCurvePda(mint));
 assert(q.market==='pump-curve'&&q.pool===null&&q.bondingCurve===curve
  ||q.market==='pump-swap'&&q.pool===String(canonicalPumpPoolPda(mint,NATIVE_MINT))&&(q.bondingCurve===null||q.bondingCurve===curve),'Promotion quote canonical market observation differs.');
 const created=Date.parse(q.createdAt),expires=Date.parse(q.expiresAt);
 assert(Number.isSafeInteger(data.now)&&data.now>=0&&Number.isSafeInteger(created)&&Number.isSafeInteger(expires)
  &&new Date(created).toISOString()===q.createdAt&&new Date(expires).toISOString()===q.expiresAt
  &&created<=data.now&&expires>data.now&&expires-created===600000,'Promotion quote exact existing lifetime/current time differs.');
 return freeze({tier:q.tier,mint:t.mint,payer:t.creatorWallet,amountTokens,usd,serviceFeeHash:facts.serviceFeeHash,
  promotionPolicySha256:facts.promotionPolicySha256,quoteId:q.id,selectedMask:7,privateQuoteOwned:false,nativePriceVerified:false,...denied});
}
