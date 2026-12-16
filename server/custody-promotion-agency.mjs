// Pure captured terms and native account codecs only. These checks grant no
// source, SQL, reservation, key, signature or transport authority. An actual
// owner-bound paid source remains mandatory in every downstream producer.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {agencyProtocolUnits,agencyProtocolSplit,decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {deriveMintRouterV3} from '../mint-router-v3.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../config/marketing-agency.js';
import {validateAgencyRules} from '../config/agency-rules.js';

function plain(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain paid agency data required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).every(k=>typeof k==='string'&&d[k].enumerable&&Object.hasOwn(d[k],'value')),'Paid agency data accessors/symbols/hidden fields refused.');return d;
}
function snapshot(value){
 let nodes=0;const seen=new Set(),copy=(v,depth=0)=>{
  assert(++nodes<=2048&&depth<=12,'Bounded paid agency data required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=4096);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  assert(v&&typeof v==='object'&&!seen.has(v),'Acyclic paid agency data required.');seen.add(v);let result;
  if(Array.isArray(v)){
   assert(Object.getPrototypeOf(v)===Array.prototype);const d=Object.getOwnPropertyDescriptors(v),length=d.length.value;assert(length<=32&&Reflect.ownKeys(d).length===length+1,'Dense bounded paid agency array required.');
   result=Array.from({length},(_,n)=>{assert(d[n]?.enumerable&&Object.hasOwn(d[n],'value'),'Paid agency array accessors refused.');return copy(d[n].value,depth+1);});
  }else result=Object.fromEntries(Object.entries(plain(v)).map(([name,d])=>[name,copy(d.value,depth+1)]));
  seen.delete(v);return result;
 };const result=copy(value);assert(Buffer.byteLength(JSON.stringify(result))<=16384,'Paid agency byte bound exceeded.');return result;
}
function exact(value,names){assert(same(Object.keys(value).sort(),names.slice().sort()),'Exact captured paid agency fields required.');return value;}
function key(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical paid agency address required.');return value;}
function unsigned(value,positive=false){assert(typeof value==='string'&&/^(0|[1-9]\d{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn&&(!positive||BigInt(value)>0n),'Exact captured paid agency u64 required.');return value;}
function captured(input,pinned){
 const terms=snapshot(input),pin=exact(snapshot(pinned),['revision','promotionRecipient','protocolUnits','rules','selectedAgents']);
 unsigned(pin.revision,true);key(pin.promotionRecipient);assert(same(pin.protocolUnits,agencyProtocolUnits())&&same(pin.selectedAgents,newLaunchAgencySelection({promotion:true}))&&same(pin.rules,validateAgencyRules(pin.rules)),'Captured paid agency allocation/selection/rules differ.');
 for(const name of ['mint','creatorWallet','feeRouter','feeRouterProgramId','feeRouterInitialAuthority'])key(terms[name]);
 assert(terms.cluster==='devnet'&&terms.feeRouterScope==='per-mint-v3'&&terms.feeRouter===String(deriveMintRouterV3(terms.feeRouterProgramId,terms.mint).address),'Captured paid agency router/network differs.');
 assert(typeof terms.transaction==='string'&&terms.transaction.length>=64&&terms.transaction.length<=88&&bs58.decode(terms.transaction).length===64&&bs58.encode(bs58.decode(terms.transaction))===terms.transaction,'Canonical original paid transaction reference required.');
 assert(terms.solClaimPercent===0&&terms.xRecipient===''&&!Object.hasOwn(terms,'xUserId')&&!Object.hasOwn(terms,'developerLockSeconds'),'Dedicated paid agency terms cannot include X/developer features.');
 const promotion=exact(terms.promotion,['tier','amountTokens','fundedMint','quoteId']);key(promotion.fundedMint);
 assert(promotion.fundedMint!==terms.mint&&['pro','premier'].includes(promotion.tier)&&Number.isSafeInteger(promotion.amountTokens)&&promotion.amountTokens>0&&typeof promotion.quoteId==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(promotion.quoteId),'Captured positive RICH promotion economics required.');
 const fee=exact(terms.launchServiceFee,['quoteId','policyHash','amountLamports','recipient']);key(fee.recipient);unsigned(fee.amountLamports);
 assert(fee.recipient!==terms.creatorWallet&&typeof fee.quoteId==='string'&&/^launch_service_\d+_[a-f0-9]{16}$/.test(fee.quoteId)&&typeof fee.policyHash==='string'&&/^[a-f0-9]{64}$/.test(fee.policyHash),'Captured SOL service quote identity required.');
 assert(same(terms.protocolSplit,agencyProtocolSplit(pin.protocolUnits))&&same(terms.marketingAgency,{version:MARKETING_AGENCY_POLICY.version,configRevision:pin.revision,selectedAgents:pin.selectedAgents}),'Captured paid agency policy/revision differs.');
 // Round-trip the actual canonical policy schema, preserving its precise
 // statement coverage. Extra flags or Standard aliases cannot join this mode.
 const canonical=canonicalLaunchPolicy({mint:terms.mint,creatorWallet:terms.creatorWallet,cluster:terms.cluster,signature:terms.transaction,communityAllocation:terms.communityAllocation,
  feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:terms.creatorWalletPercent,holderAirdropPercent:terms.holderAirdropPercent,solClaimPercent:terms.solClaimPercent},recipients:{xAccount:terms.xRecipient}}},
  pumpFeeRoute:{scope:terms.feeRouterScope,router:terms.feeRouter,programId:terms.feeRouterProgramId,initialAuthority:terms.feeRouterInitialAuthority,protocolSplit:terms.protocolSplit},marketingAgency:terms.marketingAgency,creatorLaunchBurn:promotion,launchServiceFee:fee});
 assert(same(canonical,terms),'Exact canonical captured paid policy required.');return{terms,pin};
}
export function verifyPromotionAgencyTerms(terms,pin){captured(terms,pin);}
function accountSnapshot(account){
 const d=plain(account),names=Object.keys(d);assert(names.every(k=>['owner','data','executable','lamports','rentEpoch','space'].includes(k))&&['owner','data','executable'].every(k=>d[k]),'Exact native paid agency account fields required.');
 const owner=d.owner.value,bytes=d.data.value;assert(owner instanceof PublicKey&&Object.getPrototypeOf(owner)===PublicKey.prototype&&same(Reflect.ownKeys(owner),['_bn']),'Decoded native paid account owner required.');
 assert(Object.getOwnPropertyDescriptor(owner,'_bn')?.value&&d.executable.value===false,'Nonexecutable native paid agency account required.');
 assert(bytes instanceof Uint8Array&&[Buffer.prototype,Uint8Array.prototype].includes(Object.getPrototypeOf(bytes)),'Decoded native paid account bytes required.');
 const fields=Object.getOwnPropertyDescriptors(bytes),keys=Reflect.ownKeys(fields);assert(keys.length===663&&keys.every((k,n)=>k===String(n)&&fields[k].enumerable&&Object.hasOwn(fields[k],'value')&&Number.isInteger(fields[k].value)&&fields[k].value>=0&&fields[k].value<=255),'Exact immutable 663-byte paid agency layout required.');
 return{owner:new PublicKey(PublicKey.prototype.toBytes.call(owner)),executable:false,data:Buffer.from(keys.map(k=>fields[k].value))};
}
export function verifyPromotionAgencyMint(account,input,pinned){
 const {terms,pin}=captured(input,pinned),native=accountSnapshot(account);
 // Paired conversion credits need a distinct typed private funding lineage;
 // this UnitA helper deliberately admits only the zero-credit native policy.
 assert(Array.from({length:8},(_,n)=>native.data.readBigUInt64LE(447+n*8)).every(n=>n===0n),'Native paid credit funding requires reviewed typed lineage.');
 const policy=decodeAgencyPolicyV3(native,{programId:terms.feeRouterProgramId,mint:terms.mint,creator:terms.creatorWallet,initialAuthority:terms.feeRouterInitialAuthority,shares:terms,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents});
 assert(policy.selectedMask===7&&policy.allocationModel==='carry'&&String(policy.configRevision)===pin.revision&&policy.promotionRecipient===pin.promotionRecipient&&same(policy.rules,{...pin.rules,source:'on-chain-snapshot'}),'Native captured paid agency revision/rules/carry differ.');return policy;
}
