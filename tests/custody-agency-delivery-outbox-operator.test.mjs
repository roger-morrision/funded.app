import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair} from '@solana/web3.js';
import {parseDevnetGenerationPolicy} from '../server/devnet-generation-policy.mjs';
const api=await import('../server/postgres/agency-delivery-outbox-operator.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
function rawPolicy(){return{version:3,generation:{generationId:'agency-outbox-operator-test',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
 baseline:{slot:100,blockhash:key(1)},deployment:{programId:key(2),programDataSha256:'b'.repeat(64),authority:key(3),keeper:key(4)},
 appTradeFees:{treasury:key(5),referralVault:key(6),tradeBps:100,policyRevision:1,policyHash:'c'.repeat(64)},
 storage:{databaseName:'funded_operator_test',databaseRole:'funded_app',databaseServerIdentitySha256:'d'.repeat(64),rewardFilePathSha256:'e'.repeat(64),
 isolation:{version:2,schema:'funded_private',ownerRole:'funded_owner',appRole:'funded_app',custodyWriterRole:'funded_custody',provisionerRole:'funded_provisioner'}},
 quarantine:{managedSourceMints:[],closedQaSourceMints:[],closedCaseInventorySha256:'f'.repeat(64)}},runtimeRelease:{serial:1,build:'1'.repeat(40),previousReleaseDigest:null,
 configurationSha256:'2'.repeat(64),databaseUrlSha256:'3'.repeat(64),residentConfigurationSha256:'4'.repeat(64),custodyDatabaseUrlSha256:'5'.repeat(64),operatorConfigurationSha256:'6'.repeat(64)}};}

test('agency outbox operator refuses parsed copied and absent policies before getters or SQL rendering',()=>{
 assert.equal(typeof api.renderAgencyDeliveryOutboxOperatorSQL,'function');
 for(const value of [undefined,null,{},rawPolicy(),parseDevnetGenerationPolicy(rawPolicy())])assert.throws(()=>api.renderAgencyDeliveryOutboxOperatorSQL(value),/root|loaded|policy/i);
 let reads=0;const bad={get generation(){reads++;throw Error('UNOWNED GETTER');}};
 assert.throws(()=>api.renderAgencyDeliveryOutboxOperatorSQL(bad),/root|loaded|policy/i);assert.equal(reads,0);
});

test('agency outbox operator role and database injections cannot enter an actual parsed isolation policy',()=>{
 assert.equal(typeof api.renderAgencyDeliveryOutboxOperatorSQL,'function');
 for(const role of ['funded_custody"; GRANT ALL TO PUBLIC;--','postgres','pg_write_all_data','funded_custody extra']){
  const raw=rawPolicy();raw.generation.storage.isolation.custodyWriterRole=role;assert.throws(()=>parseDevnetGenerationPolicy(raw),/isolation|role/i);
 }
 const bad=rawPolicy();bad.generation.storage.databaseName='funded; other';assert.throws(()=>parseDevnetGenerationPolicy(bad),/storage/i);
});

test('agency outbox isolated logical renderer emits only the five-column grant and immutable target binding',async()=>{
 assert.equal(typeof api.renderAgencyDeliveryOutboxOperatorSQL,'function');
 // This isolated loader exercises SQL rendering over real parsed data with a
 // test-owned identity check. It does NOT prove root-mounted policy, SQL owner,
 // actual target database/server, operator privilege or native execution.
 const policyURL=new URL('../server/devnet-generation-policy.mjs',import.meta.url).href;
 const moduleURL=new URL('../server/postgres/agency-delivery-outbox-operator.mjs?logical-renderer-test',import.meta.url).href;
 const shim='data:text/javascript,'+encodeURIComponent(`import {parseDevnetGenerationPolicy} from ${JSON.stringify(policyURL)};
 export const testPolicy=parseDevnetGenerationPolicy(${JSON.stringify(rawPolicy())});
 export function requireDevnetGenerationIsolation(value){if(value!==testPolicy)throw Error('test-owned policy required');return value.generation.storage.isolation;}
 export function requireDevnetGenerationCurrentPolicy(value){if(value!==testPolicy||value.version!==3||value.generation.storage.isolation.version!==2)throw Error('test-owned current policy required');return value;}`);
 const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===moduleURL&&specifier==='../devnet-generation-policy.mjs')return{url:shim,shortCircuit:true};return next(specifier,context);}});
 let renderer,policy;try{renderer=await import(moduleURL);policy=(await import(shim)).testPolicy;}finally{hook.deregister();}
 const result=renderer.renderAgencyDeliveryOutboxOperatorSQL(policy);
 assert.deepEqual(result,{sql:'GRANT SELECT (account_id,event_id,payload,status,result) ON TABLE public.x_post_outbox TO "funded_custody";',
  binding:{databaseName:'funded_operator_test',databaseServerIdentitySha256:'d'.repeat(64),ownerRole:'funded_owner',provisionerRole:'funded_provisioner',custodyWriterRole:'funded_custody'}});
 assert(Object.isFrozen(result)&&Object.isFrozen(result.binding));assert.throws(()=>{result.binding.databaseName='other';});
 assert.equal(result.sql.split(';').filter(Boolean).length,1);assert(!/ALL|INSERT|UPDATE|DELETE|CREATE|ALTER|REVOKE|SET ROLE|CONNECT|SCHEMA|EXECUTE/.test(result.sql));
 let reads=0;const override={get databaseName(){reads++;throw Error('OVERRIDE GETTER');}};
 assert.throws(()=>renderer.renderAgencyDeliveryOutboxOperatorSQL(policy,override),/exact|argument|override/i);assert.equal(reads,0);
});

test('agency outbox optional operator renderer leaves unselected runtime configuration unchanged',()=>{
 assert.equal(typeof api.renderAgencyDeliveryOutboxOperatorSQL,'function');
 const before={...process.env};assert.throws(()=>api.renderAgencyDeliveryOutboxOperatorSQL(),/exact|argument|policy/i);
 assert.deepEqual({...process.env},before);assert.deepEqual(Object.keys(api),['renderAgencyDeliveryOutboxOperatorSQL']);
});
