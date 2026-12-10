import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isAbsolute,resolve,dirname,relative,sep} from 'node:path';
import {readFile,lstat,realpath,open} from 'node:fs/promises';import {constants} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {reviewedMainnetManifest} from '../mainnet-program.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {mainnetReleaseVerified} from './mainnet-program.mjs';
import {deriveFeeRouter,verifyFeeRouterAccount} from '../fee-router.js';
import {MAINNET_ROUTER_LEN} from '../protocol-guard.js';
import {richAssetsAddress,decodeRichAssets} from '../rich-assets.js';
import {priceConfigAddress} from './buyback-price-signer.mjs';
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
export const mainnetBuybackDigest=value=>createHash('sha256').update(Buffer.isBuffer(value)?value:JSON.stringify(canonical(value))).digest('hex');
const supplied=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&!/REPLACE|PLACEHOLDER/i.test(value);
const key=value=>{assert(typeof value==='string');assert.equal(new PublicKey(value).toBase58(),value);return new PublicKey(value);};
export function requireMainnetBuybackPricePolicy(policy,release=reviewedMainnetManifest()){
 const approved=reviewedMainnetManifest(release);assert(approved,'The committed exact reviewed Mainnet release is required.');
 assert(exact(policy,['schemaVersion','cluster','programId','programDataSha256','upgradeAuthority','authority','guardian','priceSigner','mint','pool','assetConfiguration','maxDailyLamports','maxOrderLamports','allowCurve','allowOwnCoin']));
 assert(policy.schemaVersion===1&&policy.cluster==='mainnet-beta'&&policy.assetConfiguration==='onchain-v1');
 for(const name of ['programId','programDataSha256','upgradeAuthority'])assert.equal(policy[name],approved[name]);
 assert.equal(policy.mint,approved.fundedMint);assert.equal(policy.pool,approved.fundedPool);
 const roles=['authority','guardian','priceSigner','upgradeAuthority'].map(name=>key(policy[name]));
 assert(roles.every(role=>PublicKey.isOnCurve(role.toBytes())&&!role.equals(PublicKey.default)&&String(role)!==policy.programId)&&new Set(roles.map(String)).size===4,'Distinct selected custody roles are required.');
 assert(typeof policy.maxDailyLamports==='string'&&/^[1-9]\d*$/.test(policy.maxDailyLamports)&&BigInt(policy.maxDailyLamports)<=2000000000n);
 assert(typeof policy.maxOrderLamports==='string'&&/^[1-9]\d*$/.test(policy.maxOrderLamports)&&BigInt(policy.maxOrderLamports)<=1000000000n&&BigInt(policy.maxOrderLamports)<=BigInt(policy.maxDailyLamports));
 assert(typeof policy.allowCurve==='boolean'&&typeof policy.allowOwnCoin==='boolean');
 assert.deepEqual(policy,approved.buybackPriceSignerPolicy,'Distinct reviewed buyback policy is required.');
 assert.equal(mainnetBuybackDigest(policy),approved.independentReview.buybackPriceSignerPolicySha256,'Exact independent buyback-policy review is required.');return approved;
}
export function mainnetBuybackContextHash({deployment:d,bindings}){return mainnetBuybackDigest({runtimeSourceRevision:d.runtimeSourceRevision,releaseHash:d.releaseHash,runtimeReviewSha256:d.runtimeReviewSha256,policy:d.policy,references:d.references,listen:d.listen,bindings});}
export function mainnetBuybackAdmissionDigest({deployment:d,bindings}){return mainnetBuybackDigest({contextHash:mainnetBuybackContextHash({deployment:d,bindings}),mode:d.mode,restoreWitnessSha256:d.restoreWitnessSha256});}
export function validateMainnetBuybackBaseDeployment({deployment:d,bindings,sourceRevision,release=reviewedMainnetManifest()}){
 assert(exact(d,['schemaVersion','runtimeSourceRevision','releaseHash','runtimeReviewSha256','policy','references','listen','restoreWitnessSha256','activation','mode'])&&d.schemaVersion===1&&['signing','reconcile-only'].includes(d.mode));
 const approved=requireMainnetBuybackPricePolicy(d.policy,release);assert.equal(d.releaseHash,mainnetBuybackDigest(approved));
 assert(/^[a-f0-9]{40}$/.test(sourceRevision)&&d.runtimeSourceRevision===sourceRevision&&/^[a-f0-9]{64}$/.test(d.runtimeReviewSha256));
 assert(exact(d.listen,['host','port'])&&d.listen.host==='127.0.0.1'&&Number.isSafeInteger(d.listen.port)&&d.listen.port>=1024&&d.listen.port<=65535);
 assert(exact(d.references,['rpc','authentication','custody','journal','restoreWitness','runtimeIdentity','runtimeReview'])&&Object.values(d.references).every(value=>supplied(value)&&/^[A-Za-z][A-Za-z0-9._:-]{0,127}$/.test(value))&&new Set(Object.values(d.references)).size===7);
 assert(exact(bindings,['schemaVersion','rpcFile','authenticationFile','custodyFile','journalFile','restoreWitnessFile','runtimeIdentityFile','runtimeReviewFile'])&&bindings.schemaVersion===1);
 const files=Object.entries(bindings).filter(([name])=>name!=='schemaVersion').map(([,value])=>value);assert(files.every(value=>typeof value==='string'&&isAbsolute(value)&&resolve(value)===value)&&new Set(files).size===7);
 assert(/^[a-f0-9]{64}$/.test(d.restoreWitnessSha256));
 assert(exact(d.activation,['status','reference','digest'])&&d.activation.status==='approved'&&supplied(d.activation.reference)&&d.activation.digest===mainnetBuybackAdmissionDigest({deployment:d,bindings}),'Exact separate operational admission is required.');
 return{release:approved,contextHash:mainnetBuybackContextHash({deployment:d,bindings}),policyHash:mainnetBuybackDigest(d.policy)};
}
export function validateMainnetBuybackPriceDeployment({deployment,bindings,sourceRevision,release=reviewedMainnetManifest(),runtimeReview}){
 const admitted=validateMainnetBuybackBaseDeployment({deployment,bindings,sourceRevision,release}),runtime=runtimeReview;
 assert(exact(runtime,['status','sourceRevision','imageId','graphSha256','reviewer','reference','policySha256','contractReleaseHash'])&&runtime.status==='reviewed'&&supplied(runtime.reviewer)&&supplied(runtime.reference)&&runtime.policySha256===mainnetBuybackDigest(deployment.policy)&&runtime.contractReleaseHash===deployment.releaseHash);
 assert(/^[a-f0-9]{40}$/.test(runtime.sourceRevision)&&/^sha256:[a-f0-9]{64}$/.test(runtime.imageId)&&/^[a-f0-9]{64}$/.test(runtime.graphSha256)&&deployment.runtimeReviewSha256===mainnetBuybackDigest(runtime),'Exact independently reviewed runtime-only record is required.');
 assert(sourceRevision===runtime.sourceRevision,'Physical runtime and reviewed code revision differ.');return{...admitted,runtime};
}
// Same literal-import closure method as the maintained fresh runtime. Policy
// records are data, excluded from CODE identity and independently bound by the
// admitted releaseHash; including the record would create a hash self-reference.
export async function mainnetBuybackRuntimeGraph({rootDirectory,readSource=readFile}){
 const root=resolve(rootDirectory),queue=['server/mainnet-buyback-price-runtime.mjs','scripts/mainnet-buyback-price-service.mjs'],seen=new Set(),files=[];
 while(queue.length){const name=queue.shift();if(seen.has(name)||name==='config/mainnet-program-release.json')continue;const path=resolve(root,name);assert(path.startsWith(root+sep));seen.add(name);const raw=await readSource(path,'utf8'),source=String(raw).replaceAll('\r\n','\n');files.push({path:name,sha256:mainnetBuybackDigest(Buffer.from(source))});
  if(!name.endsWith('.json'))for(const match of source.matchAll(/\bfrom\s*['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]|\bimport\s*['"](\.[^'"]+)['"]/g)){const target=resolve(dirname(path),match[1]||match[2]||match[3]);assert(target.startsWith(root+sep));if(/\.(?:m?js|json)$/.test(target))queue.push(relative(root,target).replaceAll('\\','/'));}
 }
 for(const name of ['package.json','package-lock.json'])if(!seen.has(name))files.push({path:name,sha256:mainnetBuybackDigest(Buffer.from(String(await readSource(resolve(root,name),'utf8')).replaceAll('\r\n','\n')))});
 files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);return{files,sha256:mainnetBuybackDigest(files),excludedData:['config/mainnet-program-release.json']};
}
export async function readMainnetBuybackRuntimeIdentity(path){
 assert(process.platform==='linux'&&Number.isInteger(constants.O_NOFOLLOW));const original=await lstat(path);assert(original.isFile()&&!original.isSymbolicLink()&&original.nlink===1&&original.uid===0&&(original.mode&0o777)===0o444&&await realpath(path)===path);const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const info=await h.stat();assert(info.dev===original.dev&&info.ino===original.ino&&info.size>0&&info.size<=4096);return JSON.parse(await h.readFile('utf8'));}finally{await h.close();}
}
export function verifyMainnetBuybackRuntimeIdentity({identity,graph,sourceRevision,review}){
 assert(exact(identity,['schemaVersion','sourceRevision','imageId','graphSha256'])&&identity.schemaVersion===1&&identity.sourceRevision===sourceRevision&&sourceRevision===review.sourceRevision&&identity.imageId===review.imageId&&identity.graphSha256===graph.sha256&&graph.sha256===review.graphSha256,'Physical root-attested runtime/image or actual code graph differs from independent review.');
}
export async function verifyMainnetBuybackPriceContext({connection,policy,release,allowPaused=false}){
 requireMainnetBuybackPricePolicy(policy,release);assert.equal(await connection.getGenesisHash(),SOLANA_GENESIS['mainnet-beta']);
 const tip=await connection.getSlot('finalized');assert(Number.isSafeInteger(tip)&&tip>0);
 const program=key(policy.programId),loader=key('BPFLoaderUpgradeab1e11111111111111111111111'),data=PublicKey.findProgramAddressSync([program.toBuffer()],loader)[0],router=deriveFeeRouter(program);
 const snapshot=await connection.getMultipleAccountsInfoAndContext([program,data,router.address,priceConfigAddress(program),richAssetsAddress(program)],{commitment:'finalized',minContextSlot:tip});
 assert(Number.isSafeInteger(snapshot.context?.slot)&&snapshot.context.slot>=tip&&snapshot.value?.length===5);const slot=snapshot.context.slot,[executable,programData,header,price,assetsAccount]=snapshot.value;
 assert(mainnetReleaseVerified({account:executable,programData,programDataAddress:String(data),sha256:mainnetBuybackDigest(programData?.data||Buffer.alloc(0))},program,policy.programDataSha256,release)&&programData.data.readBigUInt64LE(4)<BigInt(slot));
 assert(header?.executable===false&&header.data.length===MAINNET_ROUTER_LEN);const global=await verifyFeeRouterAccount({programId:program,connection:{getAccountInfo:async()=>header},commitment:'finalized'});
 assert((global.verified||allowPaused&&global.reason==='protocol-paused'&&global.guard?.paused===true)&&String(global.authority)===policy.authority&&global.guard&&(allowPaused||!global.guard.paused)&&global.guard.guardian===policy.guardian);
 assert(price?.owner.equals(program)&&price.executable===false&&price.data.length===40&&price.data.subarray(0,8).equals(createHash('sha256').update('account:BuybackPriceConfig').digest().subarray(0,8))&&price.data.subarray(8).equals(key(policy.priceSigner).toBuffer()));
 const assets=decodeRichAssets(assetsAccount,{programId:program});assert(String(assets.mint)===policy.mint&&String(assets.pool)===policy.pool&&(!policy.allowCurve||assets.venue===0||assets.venue===1));
 const revision=await connection.getAccountInfoAndContext(richAssetsAddress(program,assets.revision),{commitment:'finalized',minContextSlot:slot});assert(revision.context?.slot>=slot);const historical=decodeRichAssets(revision.value,{programId:program,revision:assets.revision});
 assert(['mint','pool','tokenProgram','venue'].every(name=>String(assets[name])===String(historical[name])));return{slot:revision.context.slot,assetsRevision:assets.revision};
}
