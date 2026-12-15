// Actual primary SQL owner plus deterministic signed paired source receipts.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {custodyIsolatedNativeFixture} from './custody-isolated-native-fixture.mjs';
import {pairedClaimFixture} from './paired-claim-fixture.mjs';
import {restorePairedAccount,requirePairedClaimIntent} from '../../server/paired-claim-intent.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';

function requirePlainOptions(value){
 assert(value&&[Object.prototype,null].includes(Object.getPrototypeOf(value)),'Paired fixture requires plain data options.');
 const fields=Object.getOwnPropertyDescriptors(value);
 for(const key of Reflect.ownKeys(fields))assert(typeof key==='string'&&fields[key].enumerable&&Object.hasOwn(fields[key],'value'),
  'Paired fixture requires plain data options.');
}
export async function custodyPairedWalletFixture(t,input={}){
 requirePlainOptions(input);
 const {freshKind=null,keyFile,tokenFile,token2022=false,...options}=input;
 assert.equal(typeof token2022,'boolean','Paired fixture token2022 must be boolean.');
 for(const group of ['residentReferences','residentFinancialReferences'])if(Object.hasOwn(options,group))requirePlainOptions(options[group]);
 const whole=freshKind!==null;assert(!whole||['creator','referral'].includes(freshKind));
 const f=await custodyIsolatedNativeFixture(t,whole?{...options,pairedFunding:true,residentReferences:{...options.residentReferences,FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:keyFile},
  residentFinancialReferences:{...options.residentFinancialReferences,FUNDED_SIGNER_TOKEN_FILE:tokenFile}}:options),created=await f.prepare(),slot=f.clock.slot+50;
 const paired=await pairedClaimFixture({whole,token2022,kind:freshKind??'creator',identity:{authority:f.authority,creator:created.input.creator,mint:created.input.mint,programId:f.policy.generation.deployment.programId,programData:await readFile('tmp/devnet-approved-program-20261214/program-data.bin'),generationId:f.policy.generation.generationId,sourceSlot:slot,contextSlot:slot+100}});
 for(const [address,value]of Object.entries(paired.before.accounts)){const native=restorePairedAccount(value);if(native)f.accounts.set(address,native);else f.accounts.delete(address);}
 f.clock.slot=slot+300;
 const getTransaction=f.connection.getTransaction,getStatuses=f.connection.getSignatureStatuses,getAccount=f.connection.getAccountInfoAndContext;
 const sourceSignatures=new Set(paired.intent.sourceMembership.map(source=>source.signature));
 f.connection.getTransaction=async(signature,...args)=>(await getTransaction(signature,...args))||(sourceSignatures.has(signature)?await paired.connection.getTransaction(signature,...args):null);
 f.connection.getSignatureStatuses=async(signatures,...args)=>{const original=await getStatuses(signatures,...args),fallback=await paired.connection.getSignatureStatuses(signatures,...args);return{context:{slot:f.clock.slot+1},value:original.value.map((value,n)=>value||(sourceSignatures.has(signatures[n])?fallback.value[n]:null))};};
 f.connection.getAccountInfoAndContext=async(address,...args)=>{const own=await getAccount(address,...args);if(own.value)return own;const fallback=await paired.connection.getAccountInfoAndContext(address,...args);return{context:{slot:f.clock.slot+1},value:fallback.value};};
 f.connection.getFeeForMessage=async()=>({context:{slot:f.clock.slot+1},value:10000});
 const journal=createPairedClaimJournal({store:f.store,connection:f.connection}),intentId=requirePairedClaimIntent(paired.intent).intentHash;
 t.after(async()=>{journal.stop();await journal.drain();});
 if(whole){
  f.connection.getSlot=async()=>f.clock.slot;
  f.connection.getAccountInfo=async a=>(await f.connection.getAccountInfoAndContext(a)).value;
  f.connection.getSignaturesForAddress=async()=>[{signature:paired.intent.sourceMembership[0].signature,slot,err:null,confirmationStatus:'finalized'}];
  f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:paired.before.blockhash,lastValidBlockHeight:500}});
  f.connection.getFeeForMessage=async(_message,commitment)=>{assert.equal(commitment,'finalized');return{context:{slot:f.clock.slot+1},value:10000};};
 }else await journal.reserveIntent({intent:paired.intent,intentHash:intentId,preparation:{phase:'funding',before:paired.before}});
 return{...f,paired,journal,intentId,created};
}
