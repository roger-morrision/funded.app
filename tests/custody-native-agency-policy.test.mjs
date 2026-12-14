import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetGenerationConfigurationDigest as hash} from '../server/devnet-generation-policy.mjs';
import {validateDevnetGenerationResidentSelection} from '../server/devnet-generation-resident.mjs';
const env=()=>({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_RESIDENT:'true',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)});
test('agency public price policy references both change the actual resident configuration pin',()=>{
 assert.equal(hash({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_BUILD_ID:'b'.repeat(40),DATABASE_URL:'postgresql://disposable'}),'2062f5b59622333d11841403f6b25f84a5aa836f084a6213b97add60f38c7333');
 const base=env(),withPolicy={...base,PRICE_SIGNER_CONFIG_FILE:'/run/agency-price/public.json',PRICE_SIGNER_CONFIG_SHA256:'b'.repeat(64)};
 assert.notEqual(hash(base),hash(withPolicy));assert.notEqual(hash(withPolicy),hash({...withPolicy,PRICE_SIGNER_CONFIG_FILE:'/run/agency-price/other.json'}));assert.notEqual(hash(withPolicy),hash({...withPolicy,PRICE_SIGNER_CONFIG_SHA256:'c'.repeat(64)}));
});
test('agency partial malformed accessor and unpinned price key-role fields refuse before values are read',()=>{
 for(const patch of [{PRICE_SIGNER_CONFIG_FILE:'/run/agency-price/public.json'},{PRICE_SIGNER_CONFIG_SHA256:'b'.repeat(64)},{PRICE_SIGNER_CONFIG_FILE:'relative.json',PRICE_SIGNER_CONFIG_SHA256:'b'.repeat(64)},{PRICE_SIGNER_CONFIG_FILE:'/run/agency-price/public.json',PRICE_SIGNER_CONFIG_SHA256:'B'.repeat(64)}])assert.throws(()=>validateDevnetGenerationResidentSelection({...env(),...patch}),/price|config/i);
 for(const name of ['PRICE_SIGNER_CONFIG_FILE','PRICE_SIGNER_CONFIG_SHA256','PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_TOKEN_FILE','PRICE_SIGNER_RPC_FILE']){let touched=0;const input=env();Object.defineProperty(input,name,{enumerable:true,get(){touched++;throw Error('PRICE VALUE TOUCHED');}});assert.throws(()=>validateDevnetGenerationResidentSelection(input),/price|accessor|config/i);assert.equal(touched,0);}
});
test('agency exact public config pair adds no selected resident price key or remote handle',()=>{
 const input={...env(),PRICE_SIGNER_CONFIG_FILE:'/run/agency-price/public.json',PRICE_SIGNER_CONFIG_SHA256:'b'.repeat(64)};assert.equal(validateDevnetGenerationResidentSelection(input),true);
 for(const name of ['PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_TOKEN_FILE','PRICE_SIGNER_RPC_FILE'])assert.throws(()=>validateDevnetGenerationResidentSelection({...input,[name]:'/poison'}),/price|key|config/i);
 assert.equal(validateDevnetGenerationResidentSelection({PRICE_SIGNER_KEY_FILE:'/legacy-nonresident-reference'}),false);
});
