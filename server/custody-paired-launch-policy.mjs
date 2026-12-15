// Shape and consistency only. The private issuer independently owns the mount,
// generation, deployment, native connection and SQL commit receipt.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {NATIVE_MINT,NATIVE_MINT_2022,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {SOLANA_GENESIS} from '../solana-network.js';
import {normalizeDevnetMetadataOrigin} from '../devnet-metadata.js';
import {validateCommunityAllocation} from '../airdrop-policy.js';
import {validateFeeDistribution} from '../distribution-policy.js';

export const pairedQuoteDenied=Object.freeze({financialAdmission:false,sourceAdmission:false,signingAllowed:false,
 transportAllowed:false,activationAuthorized:false});
export const pinFields='generationId generationIdentityDigest programId programDataSha256 authority genesisHash metadataOrigin baseLaunchServicePolicySha256';
export const bindingFields='generationId generationIdentityDigest programId programDataSha256 authority genesisHash runtimeReleaseDigest';
const selection='FUNDED_DEVNET_PAIRED_LAUNCH_ENABLED',path='FUNDED_LAUNCH_PAIRED_POLICY_FILE',sha='FUNDED_LAUNCH_PAIRED_POLICY_SHA256';
export function pairedFields(value,fields){
 assert(value&&typeof value==='object'&&!types.isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype,'Plain paired fields required.');
 const names=fields.split(' '),out={};
 assert(Reflect.ownKeys(value).length===names.length,'Unexpected paired fields.');
 for(const name of names){
  const d=Object.getOwnPropertyDescriptor(value,name);
  assert(d?.enumerable&&Object.hasOwn(d,'value'),'Own paired data required.');
  out[name]=d.value;
 }
 return out;
}
function primitive(value,fields){
 const out=pairedFields(value,fields);
 assert(Object.values(out).every(v=>typeof v==='string'&&v.length<=512||Number.isSafeInteger(v)),'Bounded paired primitives required.');
 return Object.freeze(out);
}
export function pairedKey(s){
 assert(typeof s==='string'&&s.length>=32&&s.length<=44,'Canonical paired public key required.');
 const k=new PublicKey(s);
 assert(String(k)===s&&!k.equals(PublicKey.default),'Invalid paired public key.');
 return k;
}
export function pairedDigest(s){
 assert(typeof s==='string'&&/^[a-f0-9]{64}$/.test(s),'Canonical paired digest required.');
}
export function pairedLaunchPolicyReferences(env){
 assert(env&&typeof env==='object'&&!types.isProxy(env)&&[Object.prototype,null].includes(Object.getPrototypeOf(env)));
 const data={};
 for(const name of [selection,path,sha,'SOLANA_CLUSTER','VITE_SOLANA_CLUSTER']){
  const d=Object.getOwnPropertyDescriptor(env,name);
  if(d){
   assert(d.enumerable&&Object.hasOwn(d,'value')&&typeof d.value==='string','Literal paired launch settings required.');
   data[name]=d.value;
  }
 }
 assert([undefined,'true','false'].includes(data[selection]),'Literal paired launch selector required.');
 const enabled=data[selection]==='true';
 const result={enabled,policyFileVerified:false,...pairedQuoteDenied};
 if(!enabled&&!Object.hasOwn(data,path)&&!Object.hasOwn(data,sha))return Object.freeze(result);
 assert(data.SOLANA_CLUSTER==='devnet'&&data.VITE_SOLANA_CLUSTER==='devnet','Explicit Devnet required.');
 const file=data[path];pairedDigest(data[sha]);
 assert(typeof file==='string'&&file.startsWith('/')&&!/[\\\0\r\n]/.test(file)&&file.split('/').slice(1).every(p=>p&&p!=='.'&&p!=='..'),
  'Canonical Linux paired policy file required.');
 return Object.freeze({...result,policyFile:file,policySha256:data[sha]});
}
export function pairedLaunchBinding(value){
 const binding=primitive(value,bindingFields);
 assert(typeof binding.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(binding.generationId)&&binding.genesisHash===SOLANA_GENESIS.devnet);
 for(const digest of [binding.generationIdentityDigest,binding.runtimeReleaseDigest,binding.programDataSha256])pairedDigest(digest);
 pairedKey(binding.programId);pairedKey(binding.authority);
 return binding;
}
export function validatePairedLaunchPolicy(value,expected){
 const pins=primitive(expected,pinFields);
 const policy=primitive(value,'version kind cluster '+pinFields+
  ' quoteMint tokenProgram decimals feeRecipient buybackFeeRecipient lookupTable lookupAuthority lookupTableHash pricingMode maximumQuoteUnits maxObservationAgeMs');
 assert(policy.version===1&&policy.kind==='paired-v3-launch'&&policy.cluster==='devnet'&&policy.genesisHash===SOLANA_GENESIS.devnet);
 for(const [name,pin] of Object.entries(pins))assert.equal(policy[name],pin,'Paired launch deployment or service pin differs.');
 assert(typeof policy.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(policy.generationId));
 for(const name of ['baseLaunchServicePolicySha256','generationIdentityDigest','programDataSha256','lookupTableHash'])pairedDigest(policy[name]);
 assert(typeof policy.metadataOrigin==='string'&&policy.metadataOrigin.startsWith('https://')
  &&normalizeDevnetMetadataOrigin(policy.metadataOrigin)===policy.metadataOrigin,'Pinned paired metadata origin required.');
 const roles=[policy.programId,policy.authority,policy.quoteMint,policy.lookupTable,policy.feeRecipient,policy.buybackFeeRecipient];
 roles.forEach(pairedKey);pairedKey(policy.lookupAuthority);
 assert(new Set(roles).size===roles.length,'Conflicting paired launch identities.');
 assert(![String(NATIVE_MINT),String(NATIVE_MINT_2022)].includes(policy.quoteMint)
  &&[String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(policy.tokenProgram)
  &&Number.isInteger(policy.decimals)&&policy.decimals>=0&&policy.decimals<=255,'External paired asset required.');
 assert(policy.pricingMode==='exact-sdk-price-v1'&&typeof policy.maximumQuoteUnits==='string'
  &&/^[1-9]\d{0,19}$/.test(policy.maximumQuoteUnits)&&BigInt(policy.maximumQuoteUnits)<=0xffffffffffffffffn,'Explicit paired launch cost limit required.');
 assert(Number.isSafeInteger(policy.maxObservationAgeMs)&&policy.maxObservationAgeMs>0&&policy.maxObservationAgeMs<=600000,
  'Explicit freshness bound within service quote lifetime required.');
 return policy;
}
export function pairedLaunchInput(value){
 const input=primitive(value,'mint payer quoteMint preparationId communityAllocation creatorWalletPercent holderAirdropPercent');
 const {mint,payer,quoteMint,preparationId,communityAllocation,creatorWalletPercent,holderAirdropPercent}=input;
 for(const id of [mint,payer])assert(PublicKey.isOnCurve(pairedKey(id).toBytes()),'Signing point required.');
 pairedKey(quoteMint);assert(new Set([mint,payer,quoteMint]).size===3);
 assert(typeof preparationId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(preparationId));
 assert(Number.isInteger(communityAllocation)&&validateCommunityAllocation(communityAllocation).valid);
 assert(Number.isInteger(creatorWalletPercent)&&Number.isInteger(holderAirdropPercent)
  &&validateFeeDistribution({creatorWalletPercent,holderAirdropPercent,solClaimPercent:0}).valid);
 return input;
}
