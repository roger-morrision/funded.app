import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {parseDevnetGenerationPolicy,devnetGenerationDigests,devnetGenerationConfigurationDigest,validateDevnetGenerationSelection} from '../server/devnet-generation-policy.mjs';
import {loadServerEnvironment} from '../server/environment.mjs';
const api=await import('../server/devnet-generation-resident.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
const env=()=>({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_DEVNET_GENERATION_RESIDENT:'true',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)});
const policy=()=>({version:2,generation:{generationId:'devnet-resident-test',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',baseline:{slot:100,blockhash:key(1)},deployment:{programId:key(2),programDataSha256:'b'.repeat(64),authority:key(3),keeper:key(4)},appTradeFees:{treasury:key(5),referralVault:key(6),tradeBps:100,policyRevision:1,policyHash:'c'.repeat(64)},storage:{databaseName:'resident_test',databaseRole:'postgres',databaseServerIdentitySha256:'d'.repeat(64),rewardFilePathSha256:'e'.repeat(64)},quarantine:{managedSourceMints:[],closedQaSourceMints:[],closedCaseInventorySha256:'f'.repeat(64)}},runtimeRelease:{serial:1,build:'1'.repeat(40),previousReleaseDigest:null,configurationSha256:'2'.repeat(64),databaseUrlSha256:'3'.repeat(64)}});

test('resident component configuration pin extends the same compatible runtime release without changing stable generation',()=>{
 const first=parseDevnetGenerationPolicy(policy()),next=policy();next.runtimeRelease.residentConfigurationSha256='4'.repeat(64);const parsed=parseDevnetGenerationPolicy(next),a=devnetGenerationDigests(first),b=devnetGenerationDigests(parsed);assert.equal(a.generationIdentityDigest,b.generationIdentityDigest);assert.notEqual(a.runtimeReleaseDigest,b.runtimeReleaseDigest);
 for(const value of [null,true,'label','A'.repeat(64)]){const bad=policy();bad.runtimeRelease.residentConfigurationSha256=value;assert.throws(()=>parseDevnetGenerationPolicy(bad),/runtime release/);}
});
test('resident selection is distinct and refuses absent policy mixed cluster local defaults preview and runtime injection',()=>{
 assert.equal(typeof api.validateDevnetGenerationResidentSelection,'function');assert.equal(api.validateDevnetGenerationResidentSelection({}),false);assert.equal(api.validateDevnetGenerationResidentSelection(env()),true);
 for(const patch of [{FUNDED_DEVNET_GENERATION_RESIDENT:'false'},{FUNDED_DEVNET_GENERATION_POLICY_FILE:undefined,FUNDED_DEVNET_GENERATION_POLICY_SHA256:undefined},{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'devnet '},{FUNDED_SKIP_LOCAL_ENV:'false'},{FUNDED_DEVNET_RESET_PREVIEW:'true'},{NODE_OPTIONS:'--import=unreviewed'}])assert.throws(()=>api.validateDevnetGenerationResidentSelection({...env(),...patch}),/generation|resident/i);
});
test('resident selector refuses inline financial keys by name without reading values and never opens key references',()=>{
 assert.equal(typeof api.validateDevnetGenerationResidentSelection,'function');let touched=0;
 for(const name of ['SOLANA_KEEPER_SECRET_KEY','FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY','FUNDED_ADMIN_OPERATIONS_SIGNER','CUSTOM_PRIVATE_KEY']){const active=env();Object.defineProperty(active,name,{enumerable:true,get(){touched++;throw Error('PRIVATE VALUE TOUCHED');}});assert.throws(()=>api.validateDevnetGenerationResidentSelection(active),/inline|key/i);assert.equal(touched,0);}
 const refs=env();for(const name of ['SOLANA_KEEPER_SECRET_KEY_FILE','SOLANA_REFERRAL_PAYOUT_KEYPAIR_PATH','FUNDED_SIGNER_TOKEN_FILE'])refs[name]='/unopened-reference';assert.equal(api.validateDevnetGenerationResidentSelection(refs),true);assert.equal(touched,0);
 const accessor=env();Object.defineProperty(accessor,'SOLANA_KEEPER_SECRET_KEY_FILE',{enumerable:true,get(){touched++;throw Error('REFERENCE VALUE TOUCHED');}});assert.throws(()=>api.validateDevnetGenerationResidentSelection(accessor),/accessors/);assert.equal(touched,0);
 const inherited=Object.create({get SOLANA_KEEPER_SECRET_KEY(){touched++;throw Error('INHERITED KEY TOUCHED');}});Object.assign(inherited,env());assert.throws(()=>api.validateDevnetGenerationResidentSelection(inherited),/own environment/);assert.equal(touched,0);
 const hidden=env();Object.defineProperty(hidden,'SOLANA_KEEPER_SECRET_KEY_FILE',{get(){touched++;throw Error('HIDDEN REFERENCE TOUCHED');}});assert.throws(()=>api.validateDevnetGenerationResidentSelection(hidden),/hash-pinned/);assert.equal(touched,0);
});
test('resident bootstrap rejects bad selection and copied policy before store secret loader or native getters',async()=>{
 assert.equal(typeof api.initializeDevnetGenerationResident,'function');let touched=0;const poisoned={env:{},get store(){touched++;throw Error('STORE TOUCHED');},get rewardStore(){touched++;throw Error('FILE TOUCHED');},get connection(){touched++;throw Error('RPC TOUCHED');}};
 await assert.rejects(api.initializeDevnetGenerationResident(poisoned),/resident|generation/i);assert.equal(touched,0);
 const options={env:env(),policy:parseDevnetGenerationPolicy(policy())};for(const name of ['store','rewardStore','connection'])Object.defineProperty(options,name,{get(){touched++;throw Error('CAPABILITY TOUCHED');}});await assert.rejects(api.initializeDevnetGenerationResident(options),/loaded|policy/);assert.equal(touched,0);
});
test('copied resident and bootstrap identities cannot become owners or source permits',()=>{
 assert.equal(typeof api.requireDevnetGenerationResident,'function');assert.equal(typeof api.requireDevnetGenerationResidentBootstrap,'function');for(const value of [null,{resident:true,nativeVerified:true,financialAdmission:true},{generation:{component:'resident'}}]){assert.throws(()=>api.requireDevnetGenerationResident(value),/resident/i);assert.throws(()=>api.requireDevnetGenerationResidentBootstrap(value),/resident/i);}
});
test('app environment loader keeps selected resident flags from bypassing app preview and key restrictions',()=>{
 let reads=0;assert.throws(()=>loadServerEnvironment({env:{...env(),SOLANA_KEEPER_SECRET_KEY_FILE:'/poison'},readFile:()=>{reads++;throw Error('KEY FILE TOUCHED');}}),/preview|incomplete/i);assert.equal(reads,0);
});
test('resident environment validation rejects every accessor and non-string before selection hashing or conversion',()=>{
 let touched=0;const attempts=[api.validateDevnetGenerationResidentSelection,validateDevnetGenerationSelection,devnetGenerationConfigurationDigest];
 for(const name of ['UNRELATED_KEY_FILE','NODE_OPTIONS','NODE_PATH','npm_config_node_options','FUNDED_DEVNET_GENERATION_RESIDENT'])for(const validate of attempts){const input=env();Object.defineProperty(input,name,{enumerable:true,get(){touched++;throw Error('ENVIRONMENT GETTER EXECUTED');}});assert.throws(()=>validate(input),/data|accessor|environment/i);assert.equal(touched,0);}
 for(const value of [{toString(){touched++;return '/reference';}},null,1,true,()=>{touched++;}])for(const validate of attempts){assert.throws(()=>validate({...env(),SOLANA_KEEPER_SECRET_KEY_FILE:value}),/string|data|environment/i);assert.equal(touched,0);}
});
test('resident environment rejects inherited hidden and symbol ambiguity while preserving plain string and undefined pins',()=>{
 for(const validate of [api.validateDevnetGenerationResidentSelection,validateDevnetGenerationSelection,devnetGenerationConfigurationDigest]){
  const inherited=Object.assign(Object.create({UNRELATED_KEY_FILE:'/inherited'}),env());assert.throws(()=>validate(inherited),/own environment/i);
  const hidden=env();Object.defineProperty(hidden,'UNRELATED_KEY_FILE',{value:'/hidden'});assert.throws(()=>validate(hidden),/enumerable|data|environment/i);
  const symbol=env();symbol[Symbol('hidden')]='/symbol';assert.throws(()=>validate(symbol),/environment/i);
 }
 assert.equal(api.validateDevnetGenerationResidentSelection(Object.assign(Object.create(null),env(),{UNUSED:undefined})),true);assert.equal(devnetGenerationConfigurationDigest({...env(),UNUSED:undefined}),devnetGenerationConfigurationDigest(env()));
});
test('genuine process environment remains valid while selected wrong cluster refuses before secret reads',()=>{
 const names=['FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_SKIP_LOCAL_ENV'],saved=Object.fromEntries(names.map(name=>[name,process.env[name]]));let reads=0;
 try{for(const name of names)delete process.env[name];assert.equal(api.validateDevnetGenerationResidentSelection(process.env),false);assert.equal(validateDevnetGenerationSelection(process.env),false);assert.equal(typeof devnetGenerationConfigurationDigest(process.env),'string');
 Object.assign(process.env,env(),{SOLANA_CLUSTER:'mainnet-beta'});assert.throws(()=>loadServerEnvironment({env:process.env,readFile(){reads++;throw Error('SECRET REFERENCE OPENED');}}),/Devnet|cluster|generation/i);assert.equal(reads,0);
 }finally{for(const name of names)if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}
});
