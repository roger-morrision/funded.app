// Fixed readonly public policy/native role provenance. Never opens a key/token
// reference or creates a signer; caller JSON/read/fetch/verifier grants refuse.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants,lstatSync,realpathSync,openSync,closeSync,fstatSync,readSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationResidentSelection} from './devnet-generation-resident.mjs';
import {validatePriceSignerConfig} from './price-signer-service.mjs';
import {priceConfigAddress} from './buyback-price-signer.mjs';
import {verifiedProgram} from './price-signer-review.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationPriceBootstrap,assertDevnetGenerationPriceBootstrapCurrent,validateDevnetGenerationPriceSelection} from './devnet-generation-price.mjs';
const policies=new WeakMap(),limit=32768;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),key=value=>new PublicKey(value);
const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
function actual(context){
 const owned=requireDevnetGenerationAdmission(context?.generation),identity=requirePostgresStoreIdentity(context.store);context.generation.assertStoreBindings({store:context.store});
 assert(requirePostgresStoreIdentity(owned.store)===identity&&context.connection===owned.context.connection,'Actual resident price-policy owner/connection required.');let saved;
 if(owned.context.priceBootstrap){const bootstrap=owned.context.priceBootstrap;saved=requireDevnetGenerationPriceBootstrap(bootstrap);assertDevnetGenerationPriceBootstrapCurrent(bootstrap,{policy:owned.policy,env:owned.context.env});assert(validateDevnetGenerationPriceSelection(owned.context.env),'Actual selected PRICE configuration required.');}
 else{const bootstrap=owned.context.custodyBootstrap;saved=requireDevnetGenerationCustodyBootstrap(bootstrap);assertDevnetGenerationCustodyBootstrapCurrent(bootstrap,{policy:owned.policy,env:owned.context.env});assert(validateDevnetGenerationResidentSelection(owned.context.env),'Actual selected resident configuration required.');}
 assert(saved.policy===owned.policy&&saved.env===owned.context.env&&saved.connection===context.connection,'Actual private primary writer price-policy bootstrap required.');return{owned,identity,env:owned.context.env};
}
function readonlyMount(path){
 const unescape=value=>value.replace(/\\([0-7]{3})/g,(_,octal)=>String.fromCharCode(parseInt(octal,8)));
 const rows=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(row=>row.split(' ')).filter(row=>{const mount=unescape(row[4]);return path===mount||path.startsWith(mount==='/'?'/':mount+'/');}).sort((a,b)=>unescape(b[4]).length-unescape(a[4]).length);
 assert(rows.length&&rows[0][5].split(',').includes('ro'),'Price public policy requires an actual readonly mount.');
}
function publicBytes(path,expected){
 assert(process.platform==='linux'&&Number.isInteger(constants.O_NOFOLLOW)&&typeof path==='string'&&resolve(path)===path&&typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected),'Pinned Linux public price policy required.');
 for(let parent=dirname(path);;parent=dirname(parent)){const s=lstatSync(parent);assert(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0&&realpathSync(parent)===parent,'Price public policy parent ownership differs.');if(parent==='/')break;}
 readonlyMount(path);const before=lstatSync(path);assert(before.isFile()&&!before.isSymbolicLink()&&before.uid===0&&before.nlink===1&&(before.mode&0o777)===0o444&&before.size>0&&before.size<=limit&&realpathSync(path)===path,'Price public policy regular readonly file required.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);let bytes;
 try{const initial=fstatSync(fd);assert(initial.dev===before.dev&&initial.ino===before.ino&&initial.size===before.size);const buffer=Buffer.alloc(limit+1),size=readSync(fd,buffer,0,buffer.length,0),after=fstatSync(fd),named=lstatSync(path);assert(size===initial.size&&after.size===initial.size&&after.mtimeMs===initial.mtimeMs&&after.ctimeMs===initial.ctimeMs&&named.dev===initial.dev&&named.ino===initial.ino,'Price public policy changed during read.');bytes=buffer.subarray(0,size);}finally{closeSync(fd);}
 assert.equal(hash(bytes),expected,'Price public policy byte hash differs.');return bytes;
}
export function requireCustodyAgencyPricePolicy(value,{context,priceSigner}={}){
 const saved=policies.get(value);assert(saved,'Actual private native price policy required.');if(context){const {identity}=actual(context);assert(identity===saved.identity&&context.generation===saved.generation&&context.connection===saved.connection,'Price policy actual owner differs.');}if(priceSigner)assert.equal(String(priceSigner),saved.data.priceSigner);return saved.data;
}
export async function loadCustodyAgencyPricePolicy(options={}){
 assert(Object.keys(options).every(name=>['context','minContextSlot'].includes(name)),'Price policy accepts no caller loaders or verifiers.');const {context,minContextSlot=0}=options,{owned,identity,env}=actual(context);assert(Number.isSafeInteger(minContextSlot)&&minContextSlot>=0);
 await context.generation.assertReleaseCurrent();const path=env.PRICE_SIGNER_CONFIG_FILE,expected=env.PRICE_SIGNER_CONFIG_SHA256,pinnedSigner=env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER;assert(typeof pinnedSigner==='string'&&String(key(pinnedSigner))===pinnedSigner&&PublicKey.isOnCurve(key(pinnedSigner).toBytes()),'A pinned independent price public role is required.');
 const bytes=publicBytes(path,expected),config=JSON.parse(bytes.toString('utf8')),g=owned.policy.generation,program=g.deployment.programId;assert.equal(await context.connection.getGenesisHash(),g.genesisHash,'Price policy native network differs.');const tip=await context.connection.getSlot('finalized'),minimum=Math.max(g.baseline.slot,minContextSlot,tip);assert(Number.isSafeInteger(tip)&&tip>=g.baseline.slot);
 const read=await context.connection.getMultipleAccountsInfoAndContext([priceConfigAddress(program)],{commitment:'finalized',minContextSlot:minimum}),account=read?.value?.[0],data=account?.data,disc=createHash('sha256').update('account:BuybackPriceConfig').digest().subarray(0,8);
 assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=minimum&&read.value?.length===1&&account?.owner?.equals(key(program))&&account.executable===false&&Buffer.isBuffer(data)&&data.length===40&&data.subarray(0,8).equals(disc)&&data.subarray(8).equals(key(pinnedSigner).toBuffer()),'Native activated independent price role differs.');
 validatePriceSignerConfig(config,key(pinnedSigner));const entry=config.programs.find(row=>row.programId===program),reviewed=configuredDevnetProgram('devnet',program);
 assert(entry&&entry.programDataSha256===g.deployment.programDataSha256&&entry.authority===g.deployment.authority&&reviewed&&entry.upgradeAuthority===reviewed.upgradeAuthority&&entry.assetConfiguration==='onchain-v1'&&entry.allowOwnCoin===true,'Root public price allowlist differs from actual reviewed agency deployment.');
 const reader=Object.create(context.connection);reader.getMultipleAccountsInfo=async addresses=>{const r=await context.connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot:read.context.slot});assert(Number.isSafeInteger(r?.context?.slot)&&r.context.slot>=read.context.slot&&r.value?.length===addresses.length,'Price reviewed program context is stale.');return r.value;};await verifiedProgram(reader,entry);
 publicBytes(path,expected);assert.equal(await context.connection.getGenesisHash(),g.genesisHash,'Price policy native network changed.');await context.generation.assertReleaseCurrent();actual(context);
 const cap=Object.freeze({}),facts=freeze({version:1,cluster:'devnet',priceSigner:pinnedSigner,policyHash:expected,config:structuredClone(config),program:structuredClone(entry),slot:read.context.slot,financialAdmission:false});policies.set(cap,{identity,generation:context.generation,connection:context.connection,data:facts});return cap;
}
