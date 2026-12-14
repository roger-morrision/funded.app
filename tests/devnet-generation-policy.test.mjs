import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair} from '@solana/web3.js';
import {loadServerEnvironment} from '../server/environment.mjs';
import {startApplicationServices} from '../server/application-services.mjs';
import {createV3LaunchConfig} from '../server/v3-launch-config.mjs';
const api=await import('../server/devnet-generation-policy.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
const env=()=>({SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)});
const fixture=()=>({version:2,generation:{generationId:'devnet-testing-20261214',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',baseline:{slot:100,blockhash:key(1)},deployment:{programId:key(2),programDataSha256:'b'.repeat(64),authority:key(3),keeper:key(4)},appTradeFees:{treasury:key(3),referralVault:key(7),tradeBps:100,policyRevision:1,policyHash:'f'.repeat(64)},storage:{databaseName:'funded_generation_test',databaseRole:'postgres',databaseServerIdentitySha256:'c'.repeat(64),rewardFilePathSha256:'d'.repeat(64)},quarantine:{managedSourceMints:[key(5)],closedQaSourceMints:[key(6)],closedCaseInventorySha256:'e'.repeat(64)}},runtimeRelease:{serial:1,build:'1'.repeat(40),previousReleaseDigest:null,configurationSha256:'2'.repeat(64),databaseUrlSha256:'3'.repeat(64)}});

test('generation selection is inactive by default and rejects partial or wrong-network activation before file reads',()=>{
 assert.equal(typeof api.validateDevnetGenerationSelection,'function');
 assert.equal(api.validateDevnetGenerationSelection({}),false);
 assert.equal(api.validateDevnetGenerationSelection({SOLANA_CLUSTER:'mainnet-beta'}),false);
 assert.equal(api.validateDevnetGenerationSelection(env()),true);
 for(const patch of [{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'devnet '},{FUNDED_DEVNET_GENERATION_POLICY_FILE:'/tmp/policy.json'},{FUNDED_DEVNET_GENERATION_POLICY_SHA256:''},{FUNDED_DEVNET_GENERATION_POLICY_FILE:undefined}])assert.throws(()=>api.validateDevnetGenerationSelection({...env(),...patch}),/generation/i);
 for(const name of ['NODE_OPTIONS','NODE_PATH','npm_config_node_options'])assert.throws(()=>api.validateDevnetGenerationSelection({...env(),[name]:'unreviewed-runtime-hook'}),/generation/i);
});
test('strict policy rejects unknown fields malformed identities amounts and conflicting quarantines',()=>{
 assert.equal(typeof api.parseDevnetGenerationPolicy,'function');
 const good=api.parseDevnetGenerationPolicy(fixture());assert(Object.isFrozen(good.generation.baseline));
 for(const mutate of [p=>p.enabled=true,p=>p.version=1,p=>p.generation.generationId=12345678,p=>p.generation.cluster='mainnet-beta',p=>p.generation.baseline.slot=0,p=>p.generation.baseline.slot=100.5,p=>p.generation.deployment.authority='bad',p=>p.generation.appTradeFees.referralVault=p.generation.appTradeFees.treasury,p=>p.generation.appTradeFees.referralVault=p.generation.deployment.authority,p=>p.generation.appTradeFees.tradeBps=501,p=>p.generation.appTradeFees.policyHash='label',p=>p.generation.storage.databaseName='../db',p=>p.generation.quarantine.managedSourceMints.push(key(5)),p=>p.runtimeRelease.extra=true,p=>p.runtimeRelease.serial=2,p=>p.runtimeRelease.previousReleaseDigest='f'.repeat(64)]){
  const p=fixture();mutate(p);assert.throws(()=>api.parseDevnetGenerationPolicy(p),/generation/i);
 }
});
test('stable generation digest survives compatible release while exact runtime digest changes',()=>{
 assert.equal(typeof api.devnetGenerationDigests,'function');
 const first=fixture(),a=api.devnetGenerationDigests(api.parseDevnetGenerationPolicy(first));
 const next=structuredClone(first);next.runtimeRelease={...next.runtimeRelease,serial:2,previousReleaseDigest:a.runtimeReleaseDigest,build:'4'.repeat(40),configurationSha256:'5'.repeat(64)};
 const b=api.devnetGenerationDigests(api.parseDevnetGenerationPolicy(next));assert.equal(a.generationIdentityDigest,b.generationIdentityDigest);assert.notEqual(a.runtimeReleaseDigest,b.runtimeReleaseDigest);
 next.generation.baseline.slot++;assert.notEqual(api.devnetGenerationDigests(api.parseDevnetGenerationPolicy(next)).generationIdentityDigest,a.generationIdentityDigest);
 const reordered=Object.fromEntries(Object.entries(first).reverse());assert.deepEqual(api.devnetGenerationDigests(api.parseDevnetGenerationPolicy(reordered)),a);
});
test('effective configuration digest is exact and excludes only policy hash self references',()=>{
 assert.equal(typeof api.devnetGenerationConfigurationDigest,'function');
 const a={...env(),FUNDED_BUILD_ID:'1'.repeat(40),FUNDED_API_ONLY:'true',DATABASE_URL:'postgresql://test'};
 const b={...a,FUNDED_DEVNET_GENERATION_POLICY_SHA256:'b'.repeat(64)};
 assert.equal(api.devnetGenerationConfigurationDigest(a),api.devnetGenerationConfigurationDigest(b));
 for(const patch of [{FUNDED_API_ONLY:'false'},{FUNDED_ROUTER_AUTHORITY_SIGNER_URL:'http://other'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{DATABASE_URL:'postgresql://other'}])assert.notEqual(api.devnetGenerationConfigurationDigest(a),api.devnetGenerationConfigurationDigest({...a,...patch}));
 assert.equal(createHash('sha256').update('x').digest('hex').length,64);
});
test('incomplete core refuses financial activation irrespective of fake readiness flags',()=>{
 assert.equal(typeof api.assertDevnetGenerationRuntimeMode,'function');
 assert.doesNotThrow(()=>api.assertDevnetGenerationRuntimeMode({env:{},resetPreview:false}));
 assert.throws(()=>api.assertDevnetGenerationRuntimeMode({env:{...env(),FUNDED_DEVNET_GENERATION_ADAPTERS_READY:'true'},resetPreview:false}),/incomplete|preview/i);
 assert.throws(()=>api.assertDevnetGenerationRuntimeMode({env:env(),resetPreview:true}),/preview/i);
 assert.doesNotThrow(()=>api.assertDevnetGenerationRuntimeMode({env:{...env(),FUNDED_DEVNET_RESET_PREVIEW:'true',FUNDED_API_ONLY:'true'},resetPreview:true}));
});
test('caller parsed JSON filesystem injection and environment flags cannot become loaded policy authority',async()=>{
 assert.equal(typeof api.requireDevnetGenerationPolicy,'function');
 const parsed=api.parseDevnetGenerationPolicy(fixture());
 for(const value of [parsed,fixture(),{policy:parsed,validated:true},null])assert.throws(()=>api.requireDevnetGenerationPolicy(value),/loaded|owned|policy/i);
 await assert.rejects(api.loadDevnetGenerationPolicy({env:env(),fs:{readFile:()=>JSON.stringify(fixture())}}),/Linux|generation|filesystem/i);
});
test('actual environment loader refuses selected incomplete mode wrong cluster and signer before every secret branch',()=>{
 for(const patch of [{},{FUNDED_SKIP_LOCAL_ENV:'true'},{SOLANA_CLUSTER:'mainnet-beta',FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'},{FUNDED_DEVNET_RESET_PREVIEW:'true',FUNDED_API_ONLY:'true',FUNDED_PRICE_SIGNER_TOKEN_FILE:'/poison'},{FUNDED_DEVNET_RESET_PREVIEW:'true',FUNDED_API_ONLY:'true',FUNDED_SIGNER_URL:'http://poison'}]){
  let reads=0;assert.throws(()=>loadServerEnvironment({env:{...env(),FUNDED_API_TOKEN_FILE:'/poison',...patch},readFile:()=>{reads++;return '';}}),/generation|preview/i);assert.equal(reads,0);
 }
});
test('actual environment loader revalidates local activation and keeps inactive secret precedence',()=>{
 let reads=0;assert.throws(()=>loadServerEnvironment({env:{SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet'},readFile:()=>{reads++;return 'FUNDED_DEVNET_GENERATION_POLICY_FILE=/bad';}}),/generation/i);assert.equal(reads,1);
 const inactive={SOLANA_CLUSTER:'devnet',FUNDED_API_TOKEN:'existing',FUNDED_API_TOKEN_FILE:'/ignored',X_CLIENT_SECRET_FILE:'/fixture'};
 loadServerEnvironment({env:inactive,readFile:path=>path==='/fixture'?'file-secret':'X_CLIENT_SECRET=local\nFUNDED_API_TOKEN=local'});assert.equal(inactive.FUNDED_API_TOKEN,'existing');assert.equal(inactive.X_CLIENT_SECRET,'file-secret');
});
test('direct application service composition refuses incomplete selection before getters workers or listener',async()=>{
 let touches=0;const context={env:env(),get store(){touches++;throw Error('store touched');},get solanaRpcUrl(){touches++;throw Error('RPC touched');}};
 await assert.rejects(startApplicationServices(context),/incomplete|preview/i);assert.equal(touches,0);
});
test('direct launch readiness composition cannot activate incomplete generation through a caller flag',()=>{
 assert.throws(()=>createV3LaunchConfig({solanaCluster:'devnet',env:{...env(),FUNDED_DEVNET_GENERATION_ADAPTERS_READY:'true'},v3AuthorityKeypair:()=>assert.fail('No signer access')}),/incomplete|preview/i);
});
