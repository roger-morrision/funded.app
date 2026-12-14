import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {parseDevnetGenerationPolicy,devnetGenerationDigests,devnetGenerationConfigurationDigest} from '../server/devnet-generation-policy.mjs';
import {loadServerEnvironment} from '../server/environment.mjs';
import {validateDevnetGenerationResidentSelection} from '../server/devnet-generation-resident.mjs';
const api=await import('../server/devnet-generation-price.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
const env=()=>({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_PRICE_RESIDENT:'true',PRICE_SIGNER_KEY_FILE:'/unopened/key',PRICE_SIGNER_CONFIG_FILE:'/unopened/public',PRICE_SIGNER_CONFIG_SHA256:'b'.repeat(64),FUNDED_DEVNET_BUYBACK_PRICE_SIGNER:key(55),FUNDED_PRICE_PEER_TOKEN_FILE:'/unopened/peer',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)});
const policy=()=>({version:2,generation:{generationId:'devnet-resident-test',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',baseline:{slot:100,blockhash:key(1)},deployment:{programId:key(2),programDataSha256:'b'.repeat(64),authority:key(3),keeper:key(4)},appTradeFees:{treasury:key(5),referralVault:key(6),tradeBps:100,policyRevision:1,policyHash:'c'.repeat(64)},storage:{databaseName:'resident_test',databaseRole:'postgres',databaseServerIdentitySha256:'d'.repeat(64),rewardFilePathSha256:'e'.repeat(64)},quarantine:{managedSourceMints:[],closedQaSourceMints:[],closedCaseInventorySha256:'f'.repeat(64)}},runtimeRelease:{serial:1,build:'1'.repeat(40),previousReleaseDigest:null,configurationSha256:'2'.repeat(64),databaseUrlSha256:'3'.repeat(64)}});

test('independent PRICE component pin changes compatible release only and commits key reference',()=>{
 const old=parseDevnetGenerationPolicy(policy()),next=policy();next.runtimeRelease.priceConfigurationSha256='9'.repeat(64);const pinned=parseDevnetGenerationPolicy(next);assert.equal(devnetGenerationDigests(old).generationIdentityDigest,devnetGenerationDigests(pinned).generationIdentityDigest);assert.notEqual(devnetGenerationDigests(old).runtimeReleaseDigest,devnetGenerationDigests(pinned).runtimeReleaseDigest);
 for(const value of [null,true,'label','A'.repeat(64)]){next.runtimeRelease.priceConfigurationSha256=value;assert.throws(()=>parseDevnetGenerationPolicy(next),/release|price/i);}
 assert.notEqual(devnetGenerationConfigurationDigest(env()),devnetGenerationConfigurationDigest({...env(),PRICE_SIGNER_KEY_FILE:'/other'}));
});
test('independent PRICE selection refuses mixed roles and all hidden accessor or conversion inputs before reads',()=>{
 assert.equal(typeof api.validateDevnetGenerationPriceSelection,'function');assert.equal(api.validateDevnetGenerationPriceSelection({}),false);assert.equal(api.validateDevnetGenerationPriceSelection(env()),true);let reads=0;
 for(const name of ['FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_RESET_PREVIEW','FUNDED_DEVNET_GENERATION_OPERATOR','SOLANA_KEEPER_SECRET_KEY_FILE','FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE','SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE','FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE','FUNDED_SIGNER_TOKEN_FILE','FUNDED_SIGNER_URL','FUNDED_WALLET_IDENTITY_TOKEN_FILE','FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE','CUSTOM_PRIVATE_KEY','PRICE_SIGNER_KEY']){const bad=env();Object.defineProperty(bad,name,{enumerable:true,get(){reads++;throw Error('VALUE READ');}});assert.throws(()=>api.validateDevnetGenerationPriceSelection(bad),/price|generation|data|accessor/i);assert.equal(reads,0);}
 for(const patch of [{FUNDED_DEVNET_GENERATION_PRICE_RESIDENT:'false'},{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_SKIP_LOCAL_ENV:'false'},{NODE_OPTIONS:'--import=bad'},{PRICE_SIGNER_KEY_FILE:{toString(){reads++;return '/key';}}},{FUNDED_PRICE_PEER_TOKEN_FILE:undefined}])assert.throws(()=>api.validateDevnetGenerationPriceSelection({...env(),...patch}),/price|generation|data/i);
 const unrelated=env();Object.defineProperty(unrelated,'UNRELATED_FILE',{enumerable:true,get(){reads++;}});assert.throws(()=>api.validateDevnetGenerationPriceSelection(unrelated),/data|accessor/i);assert.equal(reads,0);
 assert.throws(()=>api.validateDevnetGenerationPriceSelection(Object.create(env())),/own|environment/i);
});
test('app and ordinary resident refuse PRICE component before environment secret loading',()=>{
 let reads=0;for(const selected of [env(),{...env(),FUNDED_DEVNET_GENERATION_RESIDENT:'true'}]){assert.throws(()=>loadServerEnvironment({env:selected,readFile(){reads++;throw Error('SECRET OPEN');}}),/price|generation/i);assert.throws(()=>validateDevnetGenerationResidentSelection(selected),/price|generation/i);}assert.equal(reads,0);
});
test('PRICE opaque owner and bootstrap cannot be manufactured from labels or alternate dependencies',async()=>{
 assert.equal(typeof api.requireDevnetGenerationPriceResident,'function');assert.equal(typeof api.requireDevnetGenerationPriceBootstrap,'function');for(const candidate of [{},{component:'price-resident'},Object.freeze({})]){assert.throws(()=>api.requireDevnetGenerationPriceResident(candidate),/actual|price/i);assert.throws(()=>api.requireDevnetGenerationPriceBootstrap(candidate),/actual|price/i);}
 await assert.rejects(api.initializeDevnetGenerationPriceResident({env:env(),store:{},connection:{}}),/exact|alternate|input|fields/i);
});

test('PRICE app entry refuses preview accessor by name before computing preview or loading any reference',()=>{
 let reads=0;const selected=env();Object.defineProperty(selected,'FUNDED_DEVNET_RESET_PREVIEW',{enumerable:true,get(){reads++;throw Error('PREVIEW GETTER READ');}});assert.throws(()=>loadServerEnvironment({env:selected,readFile(){reads++;throw Error('FILE READ');}}),/PRICE|generation/i);assert.equal(reads,0);
});
