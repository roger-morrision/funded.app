// Independent, keyless PRICE component. This module never opens a signing
// key or peer token and cannot construct a financial SourcePermit.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants,lstatSync,realpathSync,openSync,fstatSync,readSync,closeSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {PublicKey,Connection} from '@solana/web3.js';
import {devnetGenerationEnvironmentData,validateDevnetGenerationSelection,assertNoDevnetGenerationOperatorReferences,loadDevnetGenerationPolicy,requireDevnetGenerationCurrentPolicy,assertDevnetGenerationPriceEffectiveConfig} from './devnet-generation-policy.mjs';
import {createPostgresStore,createDevnetPricePostgresStore,requirePostgresStoreIdentity} from './postgres-store.mjs';
import {createAutomaticRewardStore} from './automatic-reward-store.mjs';
import {rewardLedgerPath} from './reward-ledger-path.mjs';
import {initializeDevnetGenerationPriceOwner,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {loadCustodyAgencyPricePolicy} from './custody-native-agency-price.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const owners=new WeakMap(),bootstraps=new WeakMap();
const selector='FUNDED_DEVNET_GENERATION_PRICE_RESIDENT';
const allowFinancial=new Set(['PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_CONFIG_FILE','PRICE_SIGNER_CONFIG_SHA256','FUNDED_DEVNET_BUYBACK_PRICE_SIGNER','FUNDED_PRICE_PEER_TOKEN_FILE']);
const absolute=value=>typeof value==='string'&&value.startsWith('/')&&!value.includes('\\')&&!value.includes('\0')&&value.length<=4096&&!value.split('/').some(v=>v==='.'||v==='..');
export function validateDevnetGenerationPriceSelection(input=process.env){
 assert(input&&typeof input==='object'&&(input===process.env||[Object.prototype,null].includes(Object.getPrototypeOf(input))),'PRICE requires own environment data.');
 for(let parent=Object.getPrototypeOf(input);parent;parent=Object.getPrototypeOf(parent))assert(!Object.getOwnPropertyDescriptor(parent,selector),'PRICE requires own selection data.');
 const selected=Object.getOwnPropertyDescriptor(input,selector);if(!selected)return false;
 assert(selected.enumerable&&Object.hasOwn(selected,'value')&&selected.value==='true','PRICE requires distinct literal selection data.');
 const names=Object.getOwnPropertyNames(input);assertNoDevnetGenerationOperatorReferences(input);
 assert(!['FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_OPERATOR','FUNDED_DEVNET_RESET_PREVIEW'].some(name=>Object.hasOwn(input,name)),'PRICE refuses mixed app/resident/operator/preview selection.');
 assert(!names.some(name=>!allowFinancial.has(name)&&(/SIGNER|SECRET_KEY|PRIVATE_KEY|KEYPAIR|TOKEN|WALLET_IDENTITY/i.test(name)||name==='FUNDED_CUSTODY_DATABASE_URL')),'PRICE refuses payout roles, API tokens and unbound signing references before values.');
 const env=devnetGenerationEnvironmentData(input);assert(validateDevnetGenerationSelection(env)&&env.FUNDED_SKIP_LOCAL_ENV==='true','PRICE requires exact Devnet policy and no local defaults.');
 assert(['PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_CONFIG_FILE','FUNDED_PRICE_PEER_TOKEN_FILE'].every(name=>absolute(env[name]))&&/^[a-f0-9]{64}$/.test(env.PRICE_SIGNER_CONFIG_SHA256||''),'PRICE requires exact pinned unopened references.');
 let key;try{key=new PublicKey(env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER);}catch{}assert(key&&String(key)===env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER&&PublicKey.isOnCurve(key.toBytes()),'PRICE requires canonical independent public key.');return true;
}
function credential(env,policy){
 const path=env.FUNDED_CUSTODY_DATABASE_URL_FILE,expected=env.FUNDED_CUSTODY_DATABASE_URL_SHA256;assert(process.platform==='linux'&&typeof path==='string'&&path.startsWith('/')&&resolve(path)===path&&/^[a-f0-9]{64}$/.test(expected),'Exact pinned Linux custody credential reference required.');
 for(let parent=dirname(path);;parent=dirname(parent)){const s=lstatSync(parent);assert(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0&&realpathSync(parent)===parent,'Custody credential parent differs.');if(parent==='/')break;}
 const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8))),mounts=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(row=>row.split(' ')).filter(row=>{const mount=unescape(row[4]);return path===mount||path.startsWith(mount==='/'?'/':mount+'/');}).sort((a,b)=>unescape(b[4]).length-unescape(a[4]).length);assert(mounts.length&&mounts[0][5].split(',').includes('ro'),'Custody credential requires an actual readonly mount.');
 const before=lstatSync(path);assert(before.isFile()&&!before.isSymbolicLink()&&before.uid===0&&before.nlink===1&&(before.mode&0o777)===0o400&&before.size>1&&before.size<=4096&&realpathSync(path)===path,'Custody credential root-owned readonly regular file required.');let bytes;const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const initial=fstatSync(fd);assert(initial.ino===before.ino&&initial.dev===before.dev&&initial.size===before.size);const buffer=Buffer.alloc(4097),size=readSync(fd,buffer,0,buffer.length,0),after=fstatSync(fd),named=lstatSync(path);assert(size===initial.size&&after.size===initial.size&&after.mtimeMs===initial.mtimeMs&&after.ctimeMs===initial.ctimeMs&&named.dev===initial.dev&&named.ino===initial.ino,'Custody credential changed during read.');bytes=buffer.subarray(0,size);}finally{closeSync(fd);}assert.equal(hash(bytes),expected,'Custody credential byte pin differs.');
 const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);assert(text.endsWith('\n')&&!text.slice(0,-1).includes('\n')&&!text.includes('\r')&&!text.includes('\0'),'Custody credential must be one URL plus LF.');const url=text.slice(0,-1);let parsed;try{parsed=new URL(url);}catch{throw Error('Custody credential URL is invalid.');}assert(['postgres:','postgresql:'].includes(parsed.protocol)&&decodeURIComponent(parsed.username)===policy.generation.storage.isolation.custodyWriterRole&&parsed.pathname==='/'+policy.generation.storage.databaseName,'Custody credential target/role differs.');assert.equal(hash(Buffer.from(url)),policy.runtimeRelease.custodyDatabaseUrlSha256,'Custody credential connection pin differs.');return url;
}
export function requireDevnetGenerationPriceResident(owner){const saved=owners.get(owner);assert(saved,'Actual private independent PRICE resident required.');return saved;}
export function requireDevnetGenerationPriceBootstrap(cap){const saved=bootstraps.get(cap);assert(saved,'Actual private independent PRICE bootstrap required.');return saved;}
export function assertDevnetGenerationPriceBootstrapCurrent(cap,{policy,env}={}){const saved=requireDevnetGenerationPriceBootstrap(cap);assert(saved.policy===policy&&saved.env===env,'Actual PRICE bootstrap binding differs.');assert(validateDevnetGenerationPriceSelection(env),'Actual PRICE selection missing.');assertDevnetGenerationPriceEffectiveConfig(policy,env);requirePostgresStoreIdentity(saved.appStore);if(saved.component==='custody')assert.equal(credential(env,policy),saved.databaseUrl,'Captured PRICE writer credential changed.');}
export async function initializeDevnetGenerationPriceResident(options={}){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact PRICE input required.');const fields=Object.getOwnPropertyDescriptors(options);assert(Reflect.ownKeys(fields).every(k=>k==='env'&&fields[k].enumerable&&Object.hasOwn(fields[k],'value')),'Exact PRICE data fields required; alternate dependencies refused.');
 const input=fields.env?.value??process.env;assert(validateDevnetGenerationPriceSelection(input),'PRICE selection required.');const env=Object.freeze(devnetGenerationEnvironmentData(input));let appStore,store;
 try{
  const policy=await loadDevnetGenerationPolicy({env});requireDevnetGenerationCurrentPolicy(policy);assertDevnetGenerationPriceEffectiveConfig(policy,env);const g=policy.generation,price=env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER,reviewed=configuredDevnetProgram('devnet',g.deployment.programId);
  assert(reviewed&&![g.deployment.authority,g.deployment.keeper,g.appTradeFees.referralVault,reviewed.upgradeAuthority].includes(price),'Independent PRICE role collides with a payout/app-owner role.');
  const rpc=new URL(env.SOLANA_RPC_URL||'');assert(['http:','https:'].includes(rpc.protocol)&&!rpc.username&&!rpc.password&&!rpc.hash,'Pinned native PRICE RPC required.');const path=rewardLedgerPath(env);assert.equal(hash(path),g.storage.rewardFilePathSha256,'Pinned PRICE FILE path differs.');
  appStore=createPostgresStore(env.DATABASE_URL,{policy,env});await appStore.health();const rewardStore=createAutomaticRewardStore(path),connection=new Connection(env.SOLANA_RPC_URL,'finalized'),parent=Object.freeze({});bootstraps.set(parent,Object.freeze({policy,env,appStore,rewardStore,connection,component:'app'}));
  const parentGeneration=await initializeDevnetGenerationPriceOwner({priceBootstrap:parent,store:appStore,rewardStore,connection});await verifyDevnetGenerationNativeContext({policy,connection});await parentGeneration.assertReleaseCurrent();await loadCustodyAgencyPricePolicy({context:{store:appStore,generation:parentGeneration,connection}});
  const databaseUrl=credential(env,policy),bootstrap=Object.freeze({});bootstraps.set(bootstrap,Object.freeze({policy,env,appStore,rewardStore,connection,databaseUrl,parentGeneration,component:'custody'}));
  store=await createDevnetPricePostgresStore(bootstrap);const generation=await initializeDevnetGenerationPriceOwner({priceBootstrap:bootstrap,store,rewardStore,connection});await parentGeneration.assertReleaseCurrent();await generation.assertReleaseCurrent();
  const owner=Object.freeze({async assertCurrent(){await parentGeneration.assertReleaseCurrent();await verifyDevnetGenerationNativeContext({policy,connection});await generation.assertReleaseCurrent();await loadCustodyAgencyPricePolicy({context:{store,generation,connection}});await parentGeneration.assertReleaseCurrent();return true;},async close(){await store.close();await appStore.close();},publicDescriptor:()=>Object.freeze({...generation.publicDescriptor(),component:'price-resident',financialAdmission:false,signingAllowed:false,transportAllowed:false})});owners.set(owner,Object.freeze({store,generation,policy,rewardStore,appStore}));return owner;
 }catch{if(store)await store.close().catch(()=>{});if(appStore)await appStore.close().catch(()=>{});throw Object.assign(new Error('Actual independent PRICE dependency bootstrap is unavailable.'),{status:503,code:'DEVNET_PRICE_BOOTSTRAP_UNAVAILABLE'});}
}
