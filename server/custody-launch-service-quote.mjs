// Fixed primary-owned fee policy and immutable private quote capture. No grant.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {constants,lstatSync,realpathSync,openSync,fstatSync,readSync,closeSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {isDeepStrictEqual as same} from 'node:util';
import {requireStandardAgencyPolicy} from './custody-launch-agency.mjs';
import {validateServiceFees} from '../service-fees.js';
import {serviceFeeRecipient} from './service-fees.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireMutableDevnetGenerationContext} from './devnet-generation-registry.mjs';
import {devnetGenerationDigests} from './devnet-generation-policy.mjs';
import * as factory from './postgres-store.mjs';
import {requireLaunchServiceQuoteCommit} from './postgres/launch-service-quotes.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
const mutations=new WeakSet(),hash=v=>createHash('sha256').update(v).digest('hex');
export function launchServiceExact(value,keys){assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact launch service input required.');const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value'in d[k]),'Exact launch service fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));}
function key(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical launch service public key required.');return value;}
export function requireLaunchServiceQuoteMutation(value){assert(mutations.has(value),'Actual private launch service quote mutation required.');return'issue-private-launch-service-quote';}
export function readCustodyPolicyFile(path,expected){

 assert(process.platform==='linux'&&typeof path==='string'&&path.startsWith('/')&&resolve(path)===path&&/^[a-f0-9]{64}$/.test(expected),'Exact pinned Linux launch service policy required.');
 for(let p=dirname(path);;p=dirname(p)){const s=lstatSync(p);assert(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0&&realpathSync(p)===p,'Launch service policy parent differs.');if(p==='/')break;}
 const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8))),mounts=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(s=>s.split(' ')).filter(s=>{const m=unescape(s[4]);return path===m||path.startsWith(m==='/'?'/':m+'/');}).sort((a,b)=>unescape(b[4]).length-unescape(a[4]).length);assert(mounts.length&&mounts[0][5].split(',').includes('ro'),'Launch service policy requires an actual readonly mount.');
 const before=lstatSync(path);assert(before.isFile()&&!before.isSymbolicLink()&&before.uid===0&&before.nlink===1&&(before.mode&0o777)===0o444&&before.size>1&&before.size<=16384&&realpathSync(path)===path,'Root-owned readonly launch service policy required.');
 let bytes;const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const initial=fstatSync(fd),buffer=Buffer.alloc(16385),size=readSync(fd,buffer,0,buffer.length,0),after=fstatSync(fd),named=lstatSync(path);assert(initial.dev===before.dev&&initial.ino===before.ino&&size===initial.size&&after.size===initial.size&&after.mtimeMs===initial.mtimeMs&&after.ctimeMs===initial.ctimeMs&&named.dev===initial.dev&&named.ino===initial.ino,'Launch service policy changed during read.');bytes=buffer.subarray(0,size);}finally{closeSync(fd);}
 assert.equal(hash(bytes),expected,'Custody policy byte pin differs.');return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
}
export function readCustodyLaunchServicePolicy(context){
 requireMutableDevnetGenerationContext(context);const {env,policy}=context,binding=devnetGenerationDigests(policy),path=env.FUNDED_LAUNCH_SERVICE_POLICY_FILE,expected=env.FUNDED_LAUNCH_SERVICE_POLICY_SHA256;
 const value=launchServiceExact(readCustodyPolicyFile(path,expected),['version','kind','generationId','generationIdentityDigest','programId','programDataSha256','authority','recipient','serviceFees',...(env.FUNDED_V3_AGENCY_ENABLED==='true'?['standardAgency']:[])]);
 if(env.FUNDED_V3_AGENCY_ENABLED==='true')requireStandardAgencyPolicy(value.standardAgency);
 const g=policy.generation;assert(value.version===1&&value.kind==='standard-v3-launch-setup'&&value.generationId===g.generationId&&value.generationIdentityDigest===binding.generationIdentityDigest,'Launch service policy epoch differs.');
 for(const name of ['programId','programDataSha256','authority'])assert.equal(value[name],g.deployment[name],'Launch service policy deployment differs.');key(value.recipient);assert.equal(value.recipient,serviceFeeRecipient(env),'Launch service policy effective treasury differs.');
 const fees=launchServiceExact(value.serviceFees,['policy','revision']),approved=validateServiceFees(fees.policy);assert(Number.isSafeInteger(fees.revision)&&fees.revision>=0,'Launch service fee revision required.');
 return{...value,serviceFees:{policy:approved,revision:fees.revision},servicePolicySha256:expected,policyHash:hash(JSON.stringify({policy:approved,revision:fees.revision}))};
}
export function createLaunchServiceQuoteProducer(options){
 const {custodyResident}=launchServiceExact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,rewardStore}=actual,{context}=requireDevnetGenerationAdmission(generation);requireMutableDevnetGenerationContext(context);
 assert(typeof factory.requireOwnedLaunchServiceQuoteRepository==='function','Actual private launch service quote repository unavailable.');const repository=factory.requireOwnedLaunchServiceQuoteRepository(store),captured=readCustodyLaunchServicePolicy(context),g=context.policy.generation,binding={generationId:g.generationId,generationIdentityDigest:devnetGenerationDigests(context.policy).generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority};let stopped=false;const active=new Set();
 const check=()=>{assert(!stopped,'Launch service quote producer stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(requireDevnetGenerationAdmission(generation).context,context);assert.equal(factory.requireOwnedLaunchServiceQuoteRepository(store),repository);generation.assertStoreBindings({store,rewardStore});assert(same(readCustodyLaunchServicePolicy(context),captured),'Launch service policy changed.');};
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const run=work=>{const operation=trackProcessOperation('launch-service-quote-producer',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const scope=quoteId=>({quoteId,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest});
 const validate=row=>{assert(row&&row.version===1&&row.kind===captured.kind&&same(row.binding,binding)&&row.servicePolicySha256===captured.servicePolicySha256&&row.policyHash===captured.policyHash&&row.amountLamports===captured.serviceFees.policy.launchLamports&&row.recipient===captured.recipient,'Actual retained launch service quote differs.');key(row.mint);key(row.payer);assert(row.payer!==row.recipient&&Date.parse(row.expiresAt)-Date.parse(row.createdAt)===600000,'Launch service quote payer/window differs.');return structuredClone(row);};
 const issue=value=>run(async()=>{const input=launchServiceExact(value,['mint','payer']);key(input.mint);key(input.payer);assert.notEqual(input.payer,captured.recipient,'Launch service payer cannot be its treasury.');await current();const nonce=randomBytes(8).toString('hex'),work=({databaseNow,quoteId})=>({row:{version:1,kind:captured.kind,id:quoteId,mint:input.mint,payer:input.payer,cluster:'devnet',genesisHash:binding.genesisHash,binding,amountLamports:captured.serviceFees.policy.launchLamports,recipient:captured.recipient,policyHash:captured.policyHash,servicePolicySha256:captured.servicePolicySha256,serviceFees:captured.serviceFees,createdAt:new Date(databaseNow).toISOString(),expiresAt:new Date(databaseNow+600000).toISOString()}});mutations.add(work);const saved=await repository.issue({...scope(null),nonce},work),row=requireLaunchServiceQuoteCommit(saved.receipt,repository);check();await current();return validate(row);});
 const inspect=value=>run(async()=>{const {quoteId}=launchServiceExact(value,['quoteId']);assert(typeof quoteId==='string'&&/^launch_service_\d+_[a-f0-9]{16}$/.test(quoteId),'Exact launch service quote ID required.');await current();const result=await repository.read(scope(quoteId)),row=requireLaunchServiceQuoteCommit(result.receipt,repository);check();await current();return validate(row);});
 return Object.freeze({issue,inspect,stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
}
