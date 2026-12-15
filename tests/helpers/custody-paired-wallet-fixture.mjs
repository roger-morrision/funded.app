// Actual primary SQL owner plus deterministic signed paired source receipts.
import {readFile} from 'node:fs/promises';
import {PublicKey} from '@solana/web3.js';
import {custodyIsolatedNativeFixture} from './custody-isolated-native-fixture.mjs';
import {pairedClaimFixture} from './paired-claim-fixture.mjs';
import {restorePairedAccount,requirePairedClaimIntent} from '../../server/paired-claim-intent.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';

export async function custodyPairedWalletFixture(t,options={}){
 const f=await custodyIsolatedNativeFixture(t,options),created=await f.prepare(),slot=f.clock.slot+50;
 const paired=await pairedClaimFixture({identity:{authority:f.authority,creator:created.input.creator,mint:created.input.mint,programId:f.policy.generation.deployment.programId,programData:await readFile('tmp/devnet-approved-program-20261214/program-data.bin'),generationId:f.policy.generation.generationId,sourceSlot:slot,contextSlot:slot+100}});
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
 await journal.reserveIntent({intent:paired.intent,intentHash:intentId,preparation:{phase:'funding',before:paired.before}});
 return{...f,paired,journal,intentId,created};
}
