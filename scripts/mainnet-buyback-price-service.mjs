import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {resolve} from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';
import {reviewedMainnetManifest} from '../mainnet-program.js';
import {validateMainnetBuybackBaseDeployment,validateMainnetBuybackPriceDeployment,mainnetBuybackAdmissionDigest,mainnetBuybackRuntimeGraph,readMainnetBuybackRuntimeIdentity,verifyMainnetBuybackRuntimeIdentity} from '../server/mainnet-buyback-price-admission.mjs';
import {prepareMainnetBuybackPriceService} from '../server/mainnet-buyback-price-runtime.mjs';

// Checks only public records and the physical code/host attestation. No RPC,
// authentication, custody, journal or restore-witness reference is opened here.
export async function checkMainnetBuybackPriceRecords({deployment,bindings,env=process.env,runtimeRoot,readRuntimeSource=readFile,readRuntimeIdentity=readMainnetBuybackRuntimeIdentity,readRuntimeReview=readMainnetBuybackRuntimeIdentity}){
 const sourceRevision=String(env.FUNDED_BUILD_ID||''),release=reviewedMainnetManifest();validateMainnetBuybackBaseDeployment({deployment,bindings,sourceRevision,release});const runtimeReview=await readRuntimeReview(bindings.runtimeReviewFile),admission=validateMainnetBuybackPriceDeployment({deployment,bindings,sourceRevision,release,runtimeReview}),root=runtimeRoot||fileURLToPath(new URL('../',import.meta.url));
 const graph=await mainnetBuybackRuntimeGraph({rootDirectory:root,readSource:readRuntimeSource}),identity=await readRuntimeIdentity(bindings.runtimeIdentityFile);verifyMainnetBuybackRuntimeIdentity({identity,graph,sourceRevision,review:admission.runtime});
 return{status:'public-runtime-records-verified',cluster:'mainnet-beta',mode:deployment.mode,runtimeSourceRevision:sourceRevision,contractSourceRevision:admission.release.sourceRevision,imageId:admission.runtime.imageId,graphSha256:graph.sha256,signingEnabled:false,financialAdmission:false,onchainActivationPerformed:false,credentialReferencesLoaded:false,rpcPerformed:false,journalWitnessVerified:false};
}
export async function runMainnetBuybackPriceService({args=process.argv.slice(2),env=process.env,readPublic=readFile,runtimeRoot,readRuntimeSource=readFile,readRuntimeIdentity=readMainnetBuybackRuntimeIdentity,readRuntimeReview=readMainnetBuybackRuntimeIdentity,output=console.log}={}){
 if(args.length===0){const value={status:'offline-default',signingEnabled:false,financialAdmission:false,usage:'--check --deployment <public.json> --bindings <public-paths.json>; explicit --start additionally requires exact operational GO.'};output(JSON.stringify(value));return value;}
 const action=args[0];assert(['--check','--start'].includes(action));assert(args.length===5&&args[1]==='--deployment'&&args[3]==='--bindings');const deployment=JSON.parse(await readPublic(resolve(args[2]),'utf8')),bindings=JSON.parse(await readPublic(resolve(args[4]),'utf8'));
 const options={deployment,bindings,env,runtimeRoot,readRuntimeSource,readRuntimeIdentity,readRuntimeReview},checked=await checkMainnetBuybackPriceRecords(options);
 if(action==='--check'){output(JSON.stringify(checked));return checked;}
 assert.equal(env.FUNDED_MAINNET_BUYBACK_PRICE_RUNTIME_GO,mainnetBuybackAdmissionDigest({deployment,bindings}),'Explicit exact operational start GO is required; it cannot admit a release or policy.');
 const runtime=await prepareMainnetBuybackPriceService({deployment,bindings,sourceRevision:String(env.FUNDED_BUILD_ID||''),runtimeRoot,readRuntimeSource,readRuntimeIdentity,readRuntimeReview});
 try{await runtime.start();}catch(error){await runtime.close();throw error;}
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{void runtime.close().catch(()=>{process.exitCode=1;});});output(JSON.stringify({event:'mainnet_buyback_price_service_started',...runtime.admission}));return runtime;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await runMainnetBuybackPriceService().catch(()=>{console.error('Mainnet buyback price service refused. Inspect protected originals; no sensitive startup error was printed.');process.exitCode=1;});
