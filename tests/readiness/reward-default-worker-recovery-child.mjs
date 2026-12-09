import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Message,PublicKey} from '@solana/web3.js';
import {bitmapPayoutFixture} from './reward-bitmap-fixture.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {createAutomaticRewardChain} from '../../server/automatic-reward-chain.mjs';
import {createRewardScheduler} from '../../server/reward-scheduler.mjs';
import {waitForProbeTermination} from '../../scripts/devnet-e2e/reward-worker-runtime.mjs';

// No endpoint/credential loader: all RPC facts are synthetic, and recovery has
// only a public-key signer whose signing method always throws.
const [mode,directory,asset,boundary,fault='none']=process.argv.slice(2);
assert(process.send&&['crash','recover'].includes(mode));
assert(['journal-lock','prepared','submitted','paid'].includes(boundary));
assert(['none','status-timeout','transaction-timeout','changed-receipt','publication-failure','lost-publication-ack'].includes(fault));
const f=bitmapPayoutFixture({asset});f.plan.kind='holder';
const path=join(directory,'ledger.json'),bankPath=join(directory,'bank.json'),store=createAutomaticRewardStore(path);
const counters={signs:0,sends:0,blockhashes:0,injected:0};
const snapshot=()=>({rows:[...f.rows].map(([key,row])=>[key,{...row,owner:String(row.owner),data:row.data.toString('base64')}]),
 balances:[...f.balances],tokens:[...f.tokens].map(([key,value])=>[key,String(value)]),
 transactions:[...f.payoutTransactions].map(([signature,tx])=>[signature,{...tx,transaction:{signatures:tx.transaction.signatures,message:tx.transaction.message.serialize().toString('base64')}}])});
async function park(){
 const terminated=waitForProbeTermination();
 await writeFile(bankPath,JSON.stringify(snapshot()));
 process.send({event:'cut',pid:process.pid,boundary,signs:f.signingCalls,sends:f.sends});
 await terminated;
}
let workerStore=store,chain;
if(mode==='crash'){
 await store.transaction(state=>{state.schedules[f.plan.id]=f.plan;});
 workerStore={...store,transaction:async mutate=>{
  const result=await store.transaction(async state=>{
   const result=await mutate(state),row=state.schedules[f.plan.id];
   if(boundary==='journal-lock'&&Object.keys(row.bitmapPayoutAttempts||{}).length)await park();
   return result;
  });
  if(boundary==='paid'&&Object.values((await store.read()).schedules[f.plan.id].payments).some(p=>p.status==='paid'))await park();
  return result;
 }};
 if(boundary==='prepared')f.beforeSend=async()=>{
  const row=(await store.read()).schedules[f.plan.id];
  assert.equal(Object.values(row.bitmapPayoutAttempts)[0].state,'prepared');await park();
 };
 if(boundary==='submitted'){
  const send=f.connection.sendRawTransaction.bind(f.connection),statuses=f.connection.getSignatureStatuses.bind(f.connection);
  f.connection.sendRawTransaction=async(...args)=>{await send(...args);throw Error('Lost acknowledgement after actual synthetic bank submission.');};
  f.connection.getSignatureStatuses=async(...args)=>{if(f.landed)await park();return statuses(...args);};
 }
 chain=f.chain();
}else{
 const bank=JSON.parse(await readFile(bankPath));
 f.rows=new Map(bank.rows.map(([key,row])=>[key,{...row,owner:new PublicKey(row.owner),data:Buffer.from(row.data,'base64')}]));
 f.balances=new Map(bank.balances);f.tokens=new Map(bank.tokens.map(([key,value])=>[key,BigInt(value)]));
 f.payoutTransactions=new Map(bank.transactions.map(([signature,tx])=>[signature,{...tx,transaction:{...tx.transaction,message:Message.from(Buffer.from(tx.transaction.message,'base64'))}}]));
 f.connection.sendRawTransaction=async()=>{counters.sends++;throw Error('Recovery broadcast forbidden.');};
 f.connection.getLatestBlockhash=async()=>{counters.blockhashes++;throw Error('Recovery fresh blockhash forbidden.');};
 if(fault==='status-timeout'||fault==='transaction-timeout'){
  f.connection[fault==='status-timeout'?'getSignatureStatuses':'getTransaction']=async()=>{counters.injected++;throw Error('Injected recovery RPC timeout.');};
 }
 if(fault==='changed-receipt')for(const tx of f.payoutTransactions.values()){tx.meta.postBalances[0]--;counters.injected++;}
 let injected=false;
 if(fault==='publication-failure'||fault==='lost-publication-ack')workerStore={...store,transaction:async mutate=>{
  const result=await store.transaction(async state=>{
   const prior=Object.values(state.schedules[f.plan.id].payoutAttempts||{}).some(a=>a.state==='prepared');
   const result=await mutate(state),verified=Object.values(state.schedules[f.plan.id].payoutAttempts||{}).some(a=>a.state==='verified');
   if(prior&&verified&&fault==='publication-failure'){counters.injected++;throw Error('Injected derived proof publication failure.');}
   if(prior&&verified&&!injected){counters.injected++;injected=true;}
   return result;
  });
  if(injected&&fault==='lost-publication-ack'){injected=false;faultConsumed=true;throw Error('Lost acknowledgement of committed proof publication.');}
  return result;
 }};
 chain=createAutomaticRewardChain({connection:f.connection,programId:f.program,cluster:'devnet',expectedProgramDataSha256:f.release.programDataSha256,
  authority:{publicKey:f.operator,remoteSign:async()=>{counters.signs++;throw Error('Recovery signing forbidden.');}}});
}
let faultConsumed=false;
const scheduler=createRewardScheduler({store:workerStore,chain,indexer:{},cluster:'devnet',captureSnapshots:false});
let error=null;
try{await scheduler.execute(200010);}catch(failure){error=String(failure.message||failure);}
assert.equal(mode,'recover','Crash cut was not reached.');
const state=await store.read();
process.send({event:'recovered',pid:process.pid,error,counters,faultConsumed,row:state.schedules[f.plan.id],version:state.version});
process.disconnect();
