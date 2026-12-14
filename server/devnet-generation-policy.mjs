import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants,openSync,closeSync,readSync,fstatSync,lstatSync,realpathSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {requireDevnetResetPreview} from './devnet-reset-preview.mjs';

export const DEVNET_GENERATION_POLICY_PATH='/run/funded-devnet-generation/policy.json';
const loaded=new WeakMap(),limit=32768;
const fail=message=>assert(false,`Devnet generation ${message}.`);
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).sort().join('|')===[...keys].sort().join('|');
export function canonicalGenerationJSON(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonicalGenerationJSON).join(',')+']';
 return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalGenerationJSON(value[key])).join(',')+'}';
}
export const devnetGenerationDigest=value=>createHash('sha256').update(Buffer.isBuffer(value)?value:canonicalGenerationJSON(value)).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const positive=value=>Number.isSafeInteger(value)&&value>0;
const key=value=>{try{return typeof value==='string'&&new PublicKey(value).toBase58()===value&&value!==PublicKey.default.toBase58();}catch{return false;}};
function freeze(value){if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
// Descriptor-first: even ignored environment names must never execute getters
// or object conversion hooks before selection, hashing or native bootstrap.
export function devnetGenerationEnvironmentData(env){
 assert(env&&typeof env==='object'&&(env===process.env||[Object.prototype,null].includes(Object.getPrototypeOf(env))),'Devnet generation requires explicit own environment entries.');
 assert(Object.getOwnPropertySymbols(env).length===0,'Devnet generation environment requires named enumerable data strings.');
 const selected=Object.create(null),descriptors=Object.getOwnPropertyDescriptors(env);
 for(const name of Object.getOwnPropertyNames(descriptors)){const descriptor=descriptors[name];assert(descriptor.enumerable&&Object.hasOwn(descriptor,'value')&&(descriptor.value===undefined||typeof descriptor.value==='string'),'Devnet generation environment refuses key/reference accessors or hidden/non-string values; requires enumerable hash-pinned data strings.');selected[name]=descriptor.value;}
 return selected;
}
export function validateDevnetGenerationSelection(env=process.env){
 assert(env&&typeof env==='object'&&(env===process.env||[Object.prototype,null].includes(Object.getPrototypeOf(env))),'Devnet generation requires explicit own environment entries.');
 const selectors=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT','FUNDED_DEVNET_GENERATION_CUSTODY_API'];for(let parent=Object.getPrototypeOf(env);parent;parent=Object.getPrototypeOf(parent))assert(selectors.every(name=>!Object.getOwnPropertyDescriptor(parent,name)),'Devnet generation selectors require own data entries.');
 const own=Object.fromEntries(selectors.map(name=>[name,Object.getOwnPropertyDescriptor(env,name)]));for(const d of Object.values(own))if(d)assert(d.enumerable&&Object.hasOwn(d,'value')&&(d.value===undefined||typeof d.value==='string'),'Devnet generation selector accessors/hidden/non-string data refuse before values.');
 if(own.FUNDED_DEVNET_GENERATION_POLICY_FILE?.value===undefined&&own.FUNDED_DEVNET_GENERATION_POLICY_SHA256?.value===undefined){assert(own.FUNDED_DEVNET_GENERATION_RESIDENT?.value===undefined&&own.FUNDED_DEVNET_GENERATION_PRICE_RESIDENT?.value===undefined&&own.FUNDED_DEVNET_GENERATION_CUSTODY_API?.value===undefined,'Devnet generation component selection requires its policy.');return false;}
 env=devnetGenerationEnvironmentData(env);
 const file=env.FUNDED_DEVNET_GENERATION_POLICY_FILE,hash=env.FUNDED_DEVNET_GENERATION_POLICY_SHA256;
 if(file===undefined&&hash===undefined)return false;
 if(['NODE_OPTIONS','NODE_PATH','npm_config_node_options'].some(name=>(env[name]??'').trim()))fail('refuses runtime injection hooks');
 if(file!==DEVNET_GENERATION_POLICY_PATH||!digest(hash)||env.SOLANA_CLUSTER!=='devnet'||env.VITE_SOLANA_CLUSTER!=='devnet')fail('requires literal Devnet clusters and exact policy path/hash before secret loading');
 return true;
}
export function assertNoDevnetGenerationOperatorReferences(env){assert(!['FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL','FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE','FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_SHA256'].some(name=>Object.hasOwn(env,name)),'Devnet generation app/resident refuses operator-only database references before secret loading.');}
export function validateDevnetGenerationCustodyAPISelection(env=process.env){
 assert(env&&typeof env==='object'&&(env===process.env||[Object.prototype,null].includes(Object.getPrototypeOf(env))),'Devnet generation custody API requires explicit own environment entries.');
 for(let parent=Object.getPrototypeOf(env);parent;parent=Object.getPrototypeOf(parent))assert(!Object.getOwnPropertyDescriptor(parent,'FUNDED_DEVNET_GENERATION_CUSTODY_API'),'Devnet generation custody API selector requires own data entry.');
 const selector=Object.getOwnPropertyDescriptor(env,'FUNDED_DEVNET_GENERATION_CUSTODY_API');if(!selector)return false;
 assert(selector.enumerable&&Object.hasOwn(selector,'value')&&selector.value==='true','Devnet generation custody API selector requires literal true data.');
 const allowedSigners=['FUNDED_SIGNER_URL','FUNDED_SIGNER_TOKEN_FILE'];
 const forbidden=Object.getOwnPropertyNames(env).find(name=>['FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT','FUNDED_DEVNET_GENERATION_OPERATOR'].includes(name)||/^FUNDED_(?:CUSTODY_|PRICE_|DEVNET_GENERATION_OPERATOR_)/.test(name)||/^PRICE_SIGNER_/.test(name)||/(?:SECRET_KEY|PRIVATE_KEY|KEYPAIR(?:_PATH)?)(?:_FILE)?$/.test(name)||/SIGNER/.test(name)&&!allowedSigners.includes(name));
 assert(!forbidden,'Devnet generation custody API refuses mixed components or private financial role references before reads.');
 env=devnetGenerationEnvironmentData(env);assert(validateDevnetGenerationSelection(env)&&env.FUNDED_API_ONLY==='true'&&env.FUNDED_SKIP_LOCAL_ENV==='true'&&[undefined,'false'].includes(env.FUNDED_DEVNET_RESET_PREVIEW),'Devnet generation custody API requires exact Devnet policy, API-only and isolated environment without preview.');
 const endpoint=env.FUNDED_SIGNER_URL,path=env.FUNDED_SIGNER_TOKEN_FILE;
 assert(typeof endpoint==='string'&&endpoint===endpoint.trim()&&endpoint.length>0&&typeof path==='string'&&path.startsWith('/')&&path.length<=4096&&!/[\0\r\n\\]/.test(path)&&!path.includes('//')&&!path.split('/').some(part=>part==='..'||part==='.'),'Devnet generation custody API requires exact monetary endpoint/token-file pair.');
 let url;try{url=new URL(endpoint);}catch{assert.fail('Devnet generation custody API endpoint invalid.');}
 assert(['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/','Devnet generation custody API endpoint invalid.');return true;
}
export function assertDevnetGenerationRuntimeMode({env=process.env,resetPreview}={}){
 if(validateDevnetGenerationCustodyAPISelection(env)){assert(resetPreview!==true,'Devnet generation custody API cannot select reset preview.');return 'custody-api';}
 assert(!Object.hasOwn(env,'FUNDED_DEVNET_GENERATION_PRICE_RESIDENT'),'Devnet generation app refuses independent PRICE component selection before secret loading.');
 assertNoDevnetGenerationOperatorReferences(env);
 assert(!['FUNDED_CUSTODY_DATABASE_URL','FUNDED_CUSTODY_DATABASE_URL_FILE','FUNDED_CUSTODY_DATABASE_URL_SHA256'].some(name=>Object.hasOwn(env,name)),'Devnet generation app refuses resident-only custody writer database references before secret loading.');
 if(!validateDevnetGenerationSelection(env))return;
 env=devnetGenerationEnvironmentData(env);
 if(resetPreview===undefined)resetPreview=env.FUNDED_DEVNET_RESET_PREVIEW==='true';
 if(resetPreview!==true||!requireDevnetResetPreview(env))fail('core integration is incomplete; only restrictive reset preview may run');
}
export function parseDevnetGenerationPolicy(input){
 assert(exact(input,['version','generation','runtimeRelease'])&&[2,3].includes(input.version),'Devnet generation policy exact schema version2/3 required.');
 const p=structuredClone(input),g=p.generation,r=p.runtimeRelease;
 assert(exact(g,['generationId','cluster','genesisHash','baseline','deployment','storage','quarantine','appTradeFees'])&&typeof g.generationId==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,95}$/.test(g.generationId)&&g.cluster==='devnet'&&g.genesisHash===SOLANA_GENESIS.devnet,'Devnet generation identity invalid.');
 assert(exact(g.appTradeFees,['treasury','referralVault','tradeBps','policyRevision','policyHash'])&&key(g.appTradeFees.treasury)&&key(g.appTradeFees.referralVault)&&g.appTradeFees.treasury!==g.appTradeFees.referralVault&&Number.isInteger(g.appTradeFees.tradeBps)&&g.appTradeFees.tradeBps>=1&&g.appTradeFees.tradeBps<=500&&positive(g.appTradeFees.policyRevision)&&digest(g.appTradeFees.policyHash),'Devnet generation immutable public app trade economics invalid.');
 assert(exact(g.baseline,['slot','blockhash'])&&positive(g.baseline.slot)&&key(g.baseline.blockhash),'Devnet generation baseline invalid.');
 assert(exact(g.deployment,['programId','programDataSha256','authority','keeper'])&&['programId','authority','keeper'].every(name=>key(g.deployment[name]))&&digest(g.deployment.programDataSha256),'Devnet generation deployment invalid.');
 assert(![g.deployment.authority,g.deployment.keeper].includes(g.appTradeFees.referralVault),'Devnet generation referral fee vault must preserve dedicated role separation.');
 assert(exact(g.storage,['databaseName','databaseRole','databaseServerIdentitySha256','rewardFilePathSha256',...(p.version===3?['isolation']:[])])&&['databaseName','databaseRole'].every(name=>typeof g.storage[name]==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(g.storage[name]))&&digest(g.storage.databaseServerIdentitySha256)&&digest(g.storage.rewardFilePathSha256),'Devnet generation storage invalid.');
 if(p.version===3){const i=g.storage.isolation,role=value=>typeof value==='string'&&/^[a-z][a-z0-9_]{2,62}$/.test(value)&&value!=='postgres'&&!value.startsWith('pg_'),names=['ownerRole','appRole','custodyWriterRole',...(i?.version===2?['provisionerRole']:[])];assert(exact(i,['version','schema',...names])&&[1,2].includes(i.version)&&i.schema==='funded_private'&&names.every(name=>role(i[name]))&&new Set(names.map(name=>i[name])).size===names.length&&g.storage.databaseRole===i.appRole,'Devnet generation exact separate SQL isolation roles invalid.');}
 assert(exact(g.quarantine,['managedSourceMints','closedQaSourceMints','closedCaseInventorySha256'])&&digest(g.quarantine.closedCaseInventorySha256),'Devnet generation quarantine invalid.');
 for(const name of ['managedSourceMints','closedQaSourceMints'])assert(Array.isArray(g.quarantine[name])&&g.quarantine[name].length<=256&&g.quarantine[name].every(key)&&new Set(g.quarantine[name]).size===g.quarantine[name].length,'Devnet generation quarantine source list invalid.');
 const releaseFields=[...(Object.hasOwn(r||{},'priceConfigurationSha256')?['priceConfigurationSha256']:[]),'serial','build','previousReleaseDigest','configurationSha256','databaseUrlSha256',...(p.version===3||Object.hasOwn(r||{},'residentConfigurationSha256')?['residentConfigurationSha256']:[]),...(p.version===3?['custodyDatabaseUrlSha256']:[]),...(g.storage.isolation?.version===2?['operatorConfigurationSha256']:[])];
 assert(exact(r,releaseFields)&&positive(r.serial)&&typeof r.build==='string'&&/^[a-f0-9]{40}$/.test(r.build)&&digest(r.configurationSha256)&&digest(r.databaseUrlSha256)&&(!Object.hasOwn(r,'residentConfigurationSha256')||digest(r.residentConfigurationSha256))&&(r.serial===1?r.previousReleaseDigest===null:digest(r.previousReleaseDigest)),'Devnet generation runtime release invalid.');
 if(Object.hasOwn(r,'priceConfigurationSha256'))assert(digest(r.priceConfigurationSha256),'Devnet generation price component release pin invalid.');
 if(g.storage.isolation?.version===2)assert(digest(r.operatorConfigurationSha256),'Devnet generation operator component release pin invalid.');
 if(p.version===3)assert(digest(r.residentConfigurationSha256)&&digest(r.custodyDatabaseUrlSha256)&&r.custodyDatabaseUrlSha256!==r.databaseUrlSha256,'Devnet generation separate resident custody credential pin invalid.');
 assert(Buffer.byteLength(canonicalGenerationJSON(p))<=limit,'Devnet generation policy exceeds size limit.');return freeze(p);
}
export function devnetGenerationDigests(policy){
 const generationIdentityDigest=devnetGenerationDigest(policy.generation);
 return {generationIdentityDigest,runtimeReleaseDigest:devnetGenerationDigest({generationIdentityDigest,runtimeRelease:policy.runtimeRelease})};
}
// Hash the effective application configuration, including credential/reference
// changes, without returning any values. Ignore process/shell noise and the
// policy's own hash/content fields to avoid a self-referential commitment.
export function devnetGenerationConfigurationDigest(env){
 const selected=Object.fromEntries(Object.entries(devnetGenerationEnvironmentData(env)).filter(([name,value])=>value!==undefined&&(/^(FUNDED_|SOLANA_|VITE_|DEVNET_|DATABASE_)/.test(name)||['NODE_ENV','HOST','PORT','DEV_MODE','RPC_ALLOW_AIRDROP','PRICE_SIGNER_CONFIG_FILE','PRICE_SIGNER_CONFIG_SHA256','PRICE_SIGNER_KEY_FILE'].includes(name))&&!/^FUNDED_DEVNET_GENERATION_POLICY(?:_FILE|_SHA256)?$/.test(name)));
 return devnetGenerationDigest(selected);
}
function readonlyMount(path){
 const unescape=value=>value.replace(/\\([0-7]{3})/g,(_,octal)=>String.fromCharCode(parseInt(octal,8)));
 const mounts=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(row=>row.split(' ')).filter(row=>{const mount=unescape(row[4]);return path===mount||path.startsWith(mount==='/'?'/':mount+'/');});
 mounts.sort((a,b)=>unescape(b[4]).length-unescape(a[4]).length);
 assert(mounts.length&&mounts[0][5].split(',').includes('ro'),'Devnet generation policy requires actual readonly mount.');
}
export async function loadDevnetGenerationPolicy(options={}){
 assert(exact(options,Object.hasOwn(options,'env')?['env']:[]),'Devnet generation filesystem injection is forbidden.');
 const env=options.env||process.env;if(!validateDevnetGenerationSelection(env))return null;
 assert(process.platform==='linux'&&Number.isInteger(constants.O_NOFOLLOW),'Devnet generation policy requires Linux filesystem verification.');
 const path=DEVNET_GENERATION_POLICY_PATH;
 for(let parent=dirname(path);;parent=dirname(parent)){const info=lstatSync(parent);assert(info.isDirectory()&&!info.isSymbolicLink()&&info.uid===0&&(info.mode&0o022)===0&&realpathSync(parent)===parent,'Devnet generation policy parent ownership invalid.');if(parent==='/')break;}
 readonlyMount(path);const before=lstatSync(path);
 assert(before.isFile()&&!before.isSymbolicLink()&&before.uid===0&&before.nlink===1&&(before.mode&0o777)===0o444&&before.size>0&&before.size<=limit&&realpathSync(path)===path,'Devnet generation root-owned policy file invalid.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);let bytes;
 try{const info=fstatSync(fd);assert(info.dev===before.dev&&info.ino===before.ino&&info.size===before.size,'Devnet generation policy changed before open.');const buffer=Buffer.alloc(limit+1),size=readSync(fd,buffer,0,buffer.length,0);const after=fstatSync(fd),named=lstatSync(path);assert(size===info.size&&after.size===info.size&&after.mtimeMs===info.mtimeMs&&after.ctimeMs===info.ctimeMs&&named.dev===info.dev&&named.ino===info.ino,'Devnet generation policy changed during read.');bytes=buffer.subarray(0,size);}finally{closeSync(fd);}
 assert(devnetGenerationDigest(bytes)===env.FUNDED_DEVNET_GENERATION_POLICY_SHA256,'Devnet generation policy byte hash mismatch.');
 const value=parseDevnetGenerationPolicy(JSON.parse(bytes.toString('utf8')));
 assert(bytes.toString('utf8')===canonicalGenerationJSON(value)||bytes.toString('utf8')===canonicalGenerationJSON(value)+'\n','Devnet generation policy must be canonical JSON.');
 loaded.set(value,Object.freeze({fileSha256:env.FUNDED_DEVNET_GENERATION_POLICY_SHA256,...devnetGenerationDigests(value)}));return value;
}
export function requireDevnetGenerationPolicy(policy){const identity=loaded.get(policy);assert(identity,'Actual root-loaded Devnet generation policy required.');return identity;}
export function requireDevnetGenerationCurrentPolicy(policy){requireDevnetGenerationPolicy(policy);assert(policy.version===3&&policy.generation.storage.isolation.version===2,'Legacy generation policy is readonly history; current four-role operator isolation required.');return policy;}
export function requireDevnetGenerationIsolation(policy){requireDevnetGenerationPolicy(policy);assert(policy.version===3,'Devnet generation version2 is readonly history; isolated custody writer requires version3.');return policy.generation.storage.isolation;}
function assertComponentEffectiveConfig(policy,env,configurationSha256){
 env=devnetGenerationEnvironmentData(env);
 requireDevnetGenerationPolicy(policy);validateDevnetGenerationSelection(env);
 assert(digest(configurationSha256)&&env.FUNDED_DEVNET_GENERATION_POLICY_SHA256===loaded.get(policy).fileSha256&&env.FUNDED_BUILD_ID===policy.runtimeRelease.build&&devnetGenerationConfigurationDigest(env)===configurationSha256,'Devnet generation effective build/configuration mismatch.');
 assert(typeof env.DATABASE_URL==='string'&&devnetGenerationDigest(Buffer.from(env.DATABASE_URL))===policy.runtimeRelease.databaseUrlSha256,'Devnet generation effective database connection mismatch.');
 for(const name of ['FUNDED_V3_FEE_ROUTER_PROGRAM_ID','FUNDED_FEE_ROUTER_PROGRAM_ID','VITE_FUNDED_V3_FEE_ROUTER_PROGRAM_ID','VITE_FUNDED_FEE_ROUTER_PROGRAM_ID'])if(env[name]!==undefined&&env[name]!=='')assert(env[name]===policy.generation.deployment.programId,'Devnet generation runtime program binding differs.');
 for(const name of ['FUNDED_V3_PROGRAM_DATA_SHA256','FUNDED_REWARD_PROGRAM_DATA_SHA256'])if(env[name]!==undefined&&env[name]!=='')assert(env[name]===policy.generation.deployment.programDataSha256,'Devnet generation runtime ProgramData binding differs.');
 for(const name of ['FUNDED_TRADE_FEE_OWNER','VITE_FUNDED_TRADE_FEE_OWNER'])if(env[name]!==undefined&&env[name]!=='')assert(env[name]===policy.generation.appTradeFees.treasury,'Devnet generation public app trade recipient differs.');
 const forbidden=Object.keys(env).find(name=>/^FUNDED_.*(?:QA|SOURCE_FENCE|ROOT_CONTROL|BOOTSTRAP)/.test(name)&&String(env[name]??'').trim()&&!['false','0','off'].includes(String(env[name])));
 assert(!forbidden,'Devnet generation refuses legacy QA/source-fence/bootstrap opt-ins.');
}
export function assertDevnetGenerationEffectiveConfig(policy,env){requireDevnetGenerationPolicy(policy);if(validateDevnetGenerationCustodyAPISelection(env))requireDevnetGenerationCurrentPolicy(policy);return assertComponentEffectiveConfig(policy,env,policy.runtimeRelease.configurationSha256);}
export function assertDevnetGenerationResidentEffectiveConfig(policy,env){requireDevnetGenerationPolicy(policy);return assertComponentEffectiveConfig(policy,env,policy.runtimeRelease.residentConfigurationSha256);}

export function assertDevnetGenerationPriceEffectiveConfig(policy,env){requireDevnetGenerationCurrentPolicy(policy);return assertComponentEffectiveConfig(policy,env,policy.runtimeRelease.priceConfigurationSha256);}
