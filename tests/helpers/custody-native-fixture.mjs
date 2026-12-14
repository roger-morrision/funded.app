// Actual disposable PG ownership; synthetic native RPC bytes only. No generation
// SourcePermit, signer admission, live network or financial acceptance is minted.
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {nativePairedDatabase} from './paired-claim-native-postgres.mjs';
import {restorePairedAccount,requirePairedClaimIntent,pairedClaimDigest} from '../../server/paired-claim-intent.mjs';
import {verifyCustodyNativeQuote} from '../../server/custody-native-costs.mjs';
import pg from 'pg';
import {createPostgresStore} from '../../server/postgres-store.mjs';
import {ownProcessStore} from '../../server/process-store-ownership.mjs';
export function nativeCustodyDatabase(test){
 const db=nativePairedDatabase(test);
 async function fixture(t,options={}){
  const f=await db.fixture(t,options);if(options.reset!==false)await db.control.query('TRUNCATE custody_reservation_aliases,custody_reservations');
  const base=f.connection;let posted=false,balance=10000000000;f.native.slot=1200;
  const connection={...base,
   getMultipleAccountsInfoAndContext:async addresses=>posted?{context:{slot:1300},value:addresses.map(a=>f.accounts.get(String(a))??null)}:{context:{slot:800},value:addresses.map(a=>Object.hasOwn(f.before.accounts,String(a))?restorePairedAccount(f.before.accounts[String(a)]):null)},
   getAccountInfoAndContext:async(a,o)=>({...await base.getAccountInfoAndContext(a,o),context:{slot:posted?1300:800}}),
   getBalanceAndContext:async()=>({context:{slot:posted?1500:1000},value:balance}),
   getFeeForMessage:async()=>({context:{slot:800},value:Number(f.before.networkFeeLamports)}),getMinimumBalanceForRentExemption:async space=>1000+space,
   isBlockhashValid:async()=>({context:{slot:800},value:true}),
   getTransaction:async(s,o)=>!posted&&s===f.original.signature?null:base.getTransaction(s,o),
   getSignatureStatuses:async ss=>({context:{slot:posted?1300:1000},value:await Promise.all(ss.map(async s=>s===f.original.signature?(posted?{slot:1200,confirmationStatus:'finalized',err:null}:null):f.intent.sourceMembership.some(source=>source.signature===s)?(await base.getSignatureStatuses([s])).value[0]:null))})};
  const partial=Transaction.from(Buffer.from(f.original.transactionBase64,'base64'));for(const s of partial.signatures)if(String(s.publicKey)===f.intent.authority)s.signature=null;
  const valid=requirePairedClaimIntent(f.intent),request={version:1,generationId:f.intent.generationId,generationIdentityDigest:'d'.repeat(64),genesisHash:f.intent.genesisHash,authority:f.intent.authority,family:'paired',intentId:valid.intentHash,intentHash:valid.intentHash,phase:f.phase,resourceKey:valid.resourceKey+':'+f.phase,
   sources:[{kind:'protected-v3-launch',mint:f.intent.mint,sourceHash:pairedClaimDigest(f.intent.sourceMembership)}],receivingWallets:[f.intent.wallet],adapter:{kind:'paired-phase-v1',input:{intent:f.intent,phase:f.phase,before:f.before}},transactionBase64:partial.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
  const quote=async(r=request,store=f.store)=>{const result=await verifyCustodyNativeQuote({store,connection,request:r});assert(result,'Actual fixed native quote required.');return result;};
  const result={...f,connection,request,quote,control:db.control,post:()=>posted=true,setBalance:v=>balance=v};result.reopen=async()=>{await f.reopen();result.store=f.store;};return result;
 }
 return{...db,fixture};
}
export async function faultCustodyStore(t,url){
 const connect=pg.Pool.prototype.connect,seen=new WeakSet(),faults={lostAck:false,unsafeBeforeCommit:false,holdCommit:null};
 const wrap=client=>{if(seen.has(client))return client;seen.add(client);const query=client.query.bind(client);let write=false;
  client.query=(...args)=>{const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(/^BEGIN/.test(sql))write=false;const custody=/^(INSERT INTO|UPDATE) custody_reservations\b/.test(sql);if(custody)write=true;
   const result=query(...args);if(custody&&faults.unsafeBeforeCommit){faults.unsafeBeforeCommit=false;return Promise.resolve(result).then(async value=>{await query('SET LOCAL synchronous_commit=off');return value;});}
   if(sql==='COMMIT'&&write)return Promise.resolve(result).then(async value=>{if(faults.holdCommit){const gate=faults.holdCommit;faults.holdCommit=null;gate.entered();await gate.release;}if(faults.lostAck){faults.lostAck=false;throw Error('CUSTODY LOST ACK AFTER REAL COMMIT');}return value;});return result;};return client;};
 t.mock.method(pg.Pool.prototype,'connect',function(callback){return typeof callback==='function'?connect.call(this,(error,client,release)=>callback(error,error?client:wrap(client),release)):connect.call(this).then(wrap);});
 const store=ownProcessStore(createPostgresStore(url));await store.health();t.after(()=>store.close());return{store,faults};
}
