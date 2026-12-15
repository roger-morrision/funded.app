// All account/review fixtures below are explicitly fabricated local banks.
// Passing these checks never represents actual Mainnet activation or signing.
import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';import {resolve,dirname} from 'node:path';import {pathToFileURL} from 'node:url';
import {mainnetLaunchFixture} from './mainnet-launch-fixture.mjs';
import {USDC_SOL_SELL_MARKET} from '../../server/token-conversion-sell.mjs';
import {tokenPricePolicyHash} from '../../server/token-conversion-sell-review.mjs';
const root=resolve('.'),stage=root;
const originalFetch=globalThis.fetch;test.before(()=>{globalThis.fetch=async()=>assert.fail('External network is denied in offline readiness tests.');});test.after(()=>{globalThis.fetch=originalFetch;});
// Only this test loader adapts mirrored canonical imports to the live repo.
async function staged(relative){const file=resolve(stage,relative);let source=await readFile(file,'utf8');const imports=[...source.matchAll(/(?:from\s*|import\s*)['"](\.[^'"]+)['"]/g)];
 for(const match of imports){const path=resolve(dirname(file),match[1]),local=path.slice(stage.length+1).replaceAll('\\','/');let url;
  if(['server/mainnet-signing-readiness.mjs','server/mainnet-launch-readiness.mjs'].includes(local))url=await staged(local);
  else url=pathToFileURL(resolve(root,path.slice(stage.length+1))).href;
  source=source.replaceAll(`'${match[1]}'`,`'${url}'`).replaceAll(`"${match[1]}"`,`"${url}"`);
 }return 'data:text/javascript;base64,'+Buffer.from(source).toString('base64');}
const load=async path=>import(await staged(path));
test('public signing preparation verifies complete fabricated Mainnet program bytes and roles without claiming execution support',async()=>{
 const {readMainnetSigningReadiness}=await load('server/mainnet-signing-readiness.mjs'),f=mainnetLaunchFixture();
 const result=await readMainnetSigningReadiness({connection:f.connection,env:f.env,release:f.release,store:f.store});
 assert.equal(result.status,'public-prerequisites-verified');assert.equal(result.publicContext.programDataSha256,f.release.programDataSha256);
 assert.equal(result.publicContext.operator,String(f.operator));assert.equal(result.publicContext.priceSigner,String(f.priceSigner));assert.equal(result.publicContext.guardian,String(f.guardian));
 assert.equal(result.signingEnabled,false);assert.equal(result.financialAdmission,false);assert.equal(result.activationAuthorized,false);assert.equal(result.liveRuntimeAdmitted,false);
 assert.equal(result.executionSupport.launchSubmission,'not-implemented');assert.equal(result.executionSupport.priceSignerService,'devnet-only');assert.equal(result.executionSupport.mainnetBuybackPriceService,'implemented-separate-runtime-unadmitted');assert.equal(result.executionSupport.mainnetBuybackExecution,'not-admitted-or-live-certified');assert.equal(result.conversion.status,'not-supplied');assert.doesNotThrow(()=>JSON.stringify(result));
 assert.equal(result.executionSupport.launchPreparation,'implemented-unsigned-standard-native-unadmitted');
 assert.equal(result.executionSupport.launchRegistration,'implemented-exact-original-unadmitted');
 assert.equal(result.executionSupport.launchSignatureCollection,'not-implemented');
 assert.equal(result.executionSupport.launchSignatureAssembly,'implemented-offline-independent-fragments-library-only');
 assert.equal(result.executionSupport.launchSignatureHandoff,'implemented-durable-cumulative-library-unadmitted');
 assert.equal(result.executionSupport.launchApplicationRoutes,'prepare-handoff-recover-register-http-blocked');
 assert.equal(result.executionSupport.launchApplicationStore,'startup-owned-isolated-postgres-unadmitted');
 assert.equal(result.executionSupport.launchOriginalTransport,'implemented-durable-single-send-library-unadmitted');
 assert.equal(result.executionSupport.launchTransport,'not-implemented');
 assert.equal(result.executionSupport.signingEnabled,false);assert.equal(result.executionSupport.financialAdmission,false);assert.equal(result.executionSupport.activationAuthorized,false);
});
test('public signing preparation rejects incomplete release before RPC and unknown changed bytes or roles fail closed',async()=>{
 const {readMainnetSigningReadiness}=await load('server/mainnet-signing-readiness.mjs');
 for(const change of [f=>{f.release.independentReview=null;},f=>{f.accounts[1].data[45]^=1;},f=>{f.accounts[3].data[8]^=1;},f=>{f.genesis='wrong-genesis';},f=>{f.accounts[2].data[41]^=1;}]){
  const f=mainnetLaunchFixture();change(f);await assert.rejects(readMainnetSigningReadiness({connection:f.connection,env:f.env,release:f.release,store:f.store}));
  if(f.release.independentReview===null)assert.equal(f.calls.length,0);
 }
});
test('mirrored launch reader exposes signing prerequisites while activation flags still grant neither launch nor signer',async()=>{
 const {createMainnetLaunchReadiness}=await load('server/mainnet-launch-readiness.mjs'),f=mainnetLaunchFixture();
 const result=await createMainnetLaunchReadiness({...f.options,env:{...f.env,VITE_ALLOW_MAINNET:'true',FUNDED_V3_LAUNCH_ENABLED:'true'}})();
 assert.equal(result.ready,false);assert.equal(result.preparation.signingEnabled,false);assert.equal(result.signingReadiness.status,'public-prerequisites-verified');assert.equal(result.signingReadiness.signingEnabled,false);
});
function conversionFixture(){const f=mainnetLaunchFixture();f.config={cluster:'mainnet-beta',programId:f.release.programId,programDataSha256:f.release.programDataSha256,upgradeAuthority:f.release.upgradeAuthority,authority:String(f.operator),priceSigner:String(f.priceSigner),quotePolicy:{quoteMint:USDC_SOL_SELL_MARKET.mint,pool:USDC_SOL_SELL_MARKET.pool,maxOrderQuoteRaw:'10000000',maxDailyQuoteRaw:'100000000',maximumSlippageBps:100,maximumLiquidityClipBps:25}};f.release.priceSignerPolicy=structuredClone(f.config);f.release.independentReview.priceSignerPolicySha256=tokenPricePolicyHash(f.config);
 const roles=['controller','operator','price-attestation'],spec={schemaVersion:1,cluster:'mainnet-beta',role:'operator',mode:'recovery-only',programId:f.config.programId,programDataSha256:f.config.programDataSha256,policyHash:undefined,journalReferences:Object.fromEntries(roles.map(r=>[r,'journal-'+r])),rpcReferences:Object.fromEntries(roles.map(r=>[r,'rpc-'+r])),authenticationReferences:Object.fromEntries(roles.map(r=>[r,'auth-'+r])),custodyReference:'custody-operator',origins:{operator:'https://operator.invalid/','price-attestation':'https://price.invalid/'}};
 return {f,spec,roles};}
test('conversion readiness reuses the existing real public validator without reading files or admitting a runtime',async()=>{
 const {assessMainnetConversionConfiguration}=await load('server/mainnet-signing-readiness.mjs'),{tokenPricePolicyHash}=await import('../../server/token-conversion-sell-review.mjs');
 const {f,spec,roles}=conversionFixture();spec.policyHash=tokenPricePolicyHash(f.config);
 const deployment={schemaVersion:1,spec,policy:f.config,release:f.release,listen:{host:'127.0.0.1',port:9876},activation:{status:'disabled'}},bindings={schemaVersion:1,rpcFiles:{'rpc-operator':resolve('tmp/nonexistent-mainnet-rpc')},journalFiles:Object.fromEntries(roles.map(r=>['journal-'+r,resolve('tmp/nonexistent-'+r)])),authenticationFiles:{'auth-operator':resolve('tmp/nonexistent-auth')}};
 const conversion={deployment,bindings,sourceRevision:f.release.sourceRevision};
 const args={conversion,release:f.release,operator:f.config.authority,priceSigner:f.config.priceSigner};
 const result=assessMainnetConversionConfiguration(args);assert.equal(result.status,'configuration-valid');assert.equal(result.filesVerified,false);assert.equal(result.liveRuntimeAdmitted,false);assert.equal(result.signingEnabled,false);
 assert.equal(assessMainnetConversionConfiguration({...args,operator:f.release.upgradeAuthority}).status,'blocked');
 assert.equal(assessMainnetConversionConfiguration({...args,conversion:{...conversion,sourceRevision:'f'.repeat(40)}}).status,'blocked');
});
test('actual launch and signer boot guards still refuse Mainnet before wallet keys credentials or RPC',async()=>{
 const {submitPumpDevnetLaunch}=await import('../../launch-flow.js'),{loadPriceSignerRuntime}=await import('../../server/price-signer-bootstrap.mjs');
 let forbidden=0;const blocked=new Proxy({},{get(){forbidden++;throw Error('No live capability permitted.');}});
 await assert.rejects(submitPumpDevnetLaunch({cluster:'mainnet-beta',provider:blocked,connection:blocked,input:{}}),/Mainnet coin launching is not enabled/);
 const reads=[];await assert.rejects(loadPriceSignerRuntime({env:{PRICE_SIGNER_CONFIG_FILE:'public-only.json'},read:file=>{reads.push(file);assert.equal(file,'public-only.json');return JSON.stringify({cluster:'mainnet-beta'});},connectionFactory:()=>{forbidden++;throw Error('No RPC');}}),/Mainnet price signing is disabled/);
 assert.deepEqual(reads,['public-only.json']);assert.equal(forbidden,0);
});
