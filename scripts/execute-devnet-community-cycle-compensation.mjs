// Separate approved reconstructed-snapshot compensation. Never changes original
// deadlines, restores archive provenance, or deploys a program.
import assert from 'node:assert/strict';
import {open,mkdir,readFile,readdir,unlink,lstat} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';import {pathToFileURL} from 'node:url';
import {Connection,PublicKey,Keypair} from '@solana/web3.js';
import {unpackAccount,unpackMint,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';import bs58 from 'bs58';
import {loadServerEnvironment} from '../server/environment.mjs';import {createRemoteSigner,assertNoLocalKeys} from '../server/remote-signer.mjs';
import {signTransaction} from '../server/transaction-signing.mjs';
import {DEVNET_GENESIS_HASH,readProgramDataEvidence} from '../server/automatic-reward-chain.mjs';
import {runCompensationBatch,checkCompensationBudget} from '../server/community-compensation.mjs';
import {persistCompensationJournal,reserveCompensationAllocations} from './execute-devnet-community-compensation.mjs';
import {CYCLE_APPROVAL as A,cycleDigest,cycleUnits as units,validateCycleCompensationPlan,freshCycleTransaction,requireSavedCycleWire,
 verifyCurrentCycle,verifyCyclePhaseReceipt,verifyCyclePayment} from '../server/community-cycle-compensation.mjs';
import {proveExpiredCyclePayout,validateExpiredCycleProof,authorizeExpiredCycleReplacement,persistExpiredCycleArchive,cycleAttemptLiability} from '../server/community-cycle-expiry.mjs';
const pub=x=>new PublicKey(x);
async function syncDir(path){let h;try{h=await open(path,'r');await h.sync();}catch(e){if(process.platform!=='win32')throw e;}finally{await h?.close();}}
async function directory(path){await mkdir(path,{recursive:true,mode:0o700});assert(!(await lstat(path)).isSymbolicLink());await syncDir(dirname(path));}
async function bank(connection,addresses,floor=0){const map=new Map(),keys=[...new Set(addresses)];let slot=floor;
 for(let at=0;at<keys.length;at+=100){const part=keys.slice(at,at+100),r=await connection.getMultipleAccountsInfoAndContext(part.map(pub),{commitment:'finalized',minContextSlot:slot});
  assert(Number.isSafeInteger(r.context.slot)&&r.context.slot>=slot);assert.equal(r.value.length,part.length);slot=r.context.slot;r.value.forEach((info,i)=>map.set(part[i],info));}
 return{map,slot};}
const paidByMint=(phases,proofs)=>{const result=new Map();for(const p of phases)if(p.kind==='payout'&&proofs.has(p.id))result.set(p.cycle.mint,(result.get(p.cycle.mint)||0n)+units(p.payout.amountBaseUnits));return result;};
function sourceAccount(c,info,vault){assert(info?.owner.equals(TOKEN_2022_PROGRAM_ID));const a=unpackAccount(pub(c.source),info,TOKEN_2022_PROGRAM_ID);assert(a.isInitialized&&!a.isFrozen&&a.mint.equals(pub(c.mint))&&a.owner.equals(pub(vault)));assert.equal(a.delegate,null);return a;}
async function inspect(connection,plan,phases,proofs,floor=0){
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);const program=await readProgramDataEvidence(connection,pub(A.program));assert(program.account?.executable);assert.equal(program.sha256,A.programHash);
 const setup=phases.filter(p=>p.kind==='setup'),payouts=phases.filter(p=>p.kind==='payout'),paid=paidByMint(phases,proofs);
 const addresses=[A.owner,...setup.flatMap(p=>[p.cycle.mint,p.vault,p.cycle.source,p.cycle.reserve,p.cycle.cycle,p.originalDrop]),...payouts.flatMap(p=>[p.payout.destination,p.payout.payment,p.payout.originalPayment])];
 const observed=await bank(connection,addresses,floor);
 for(const p of setup){const c=p.cycle,mi=observed.map.get(c.mint);assert(mi?.owner.equals(TOKEN_2022_PROGRAM_ID));const mint=unpackMint(pub(c.mint),mi,TOKEN_2022_PROGRAM_ID);assert(mint.isInitialized&&mint.decimals===c.decimals);
  const committed=proofs.has(p.id);assert(committed||!observed.map.get(c.reserve)&&!observed.map.get(c.cycle),'Unknown cycle commitment requires reconciliation');
  const state=verifyCurrentCycle(c,observed.map,String(paid.get(c.mint)||0n),{allowAbsent:!committed});
  if(state){assert.equal(state.cycle.cutoffAt,plan.cutoffAt);assert.equal(state.cycle.payoutAt,plan.payoutAt);}
  const source=sourceAccount(c,observed.map.get(c.source),p.vault);assert(source.amount>=units(c.manifest.totalAmount)-(paid.get(c.mint)||0n),'Vault cannot cover every unpaid allocation');
  assert.equal(observed.map.get(p.originalDrop),null,'An original community drop now exists');
 }
 for(const p of payouts){const r=p.payout;assert.equal(observed.map.get(r.originalPayment),null,'Original allocation is already paid');
  const info=observed.map.get(r.destination);if(info){assert(info.owner.equals(TOKEN_2022_PROGRAM_ID));const a=unpackAccount(pub(r.destination),info,TOKEN_2022_PROGRAM_ID);assert(a.isInitialized&&!a.isFrozen&&a.mint.equals(pub(p.cycle.mint))&&a.owner.equals(pub(r.recipient)));}
  if(proofs.has(p.id))verifyCyclePayment(p,observed.map.get(r.payment));else assert.equal(observed.map.get(r.payment),null,'Unverified compensation payment exists');
 }
 return observed;
}
function phaseAccounts(p){return[...new Set([A.owner,p.cycle.source,p.vault,p.cycle.reserve,p.cycle.cycle,...(p.payout?[p.payout.destination,p.payout.payment]:[])])];}
function simulatedAccounts(result,addresses){assert.equal(result.length,addresses.length);return new Map(result.map((a,i)=>[addresses[i],a?{...a,owner:pub(a.owner),data:Buffer.from(a.data[0],'base64')}:null]));}
async function quotePhase(connection,plan,phases,phase,proofs){
 const before=await inspect(connection,plan,phases,proofs),recent=await connection.getLatestBlockhash('finalized'),tx=freshCycleTransaction(phase,recent.blockhash),addresses=phaseAccounts(phase);
 if(phase.kind==='payout')assert(proofs.has(phases.find(p=>p.kind==='setup'&&p.cycle.mint===phase.cycle.mint).id),'Payout setup is not finalized');
 const fee=(await connection.getFeeForMessage(tx.message,'finalized')).value;assert(Number.isSafeInteger(fee)&&fee>0);
 const simulation=await connection.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',minContextSlot:before.slot,accounts:{encoding:'base64',addresses}});
 assert.equal(simulation.value.err,null,'Fresh exact-phase unsigned simulation failed');const after=simulatedAccounts(simulation.value.accounts,addresses),c=phase.cycle;
 const paid=paidByMint(phases,proofs).get(c.mint)||0n,nextPaid=paid+(phase.payout?units(phase.payout.amountBaseUnits):0n);
 verifyCurrentCycle(c,after,String(nextPaid));const preAmount=sourceAccount(c,before.map.get(c.source),phase.vault).amount,postAmount=sourceAccount(c,after.get(c.source),phase.vault).amount;
 assert.equal(preAmount-postAmount,phase.payout?units(phase.payout.amountBaseUnits):0n);
 if(phase.payout){verifyCyclePayment(phase,after.get(phase.payout.payment));const info=after.get(phase.payout.destination),to=unpackAccount(pub(phase.payout.destination),info,TOKEN_2022_PROGRAM_ID),old=before.map.get(phase.payout.destination);
  assert(to.owner.equals(pub(phase.payout.recipient))&&to.mint.equals(pub(c.mint)));const amount=old?unpackAccount(pub(phase.payout.destination),old,TOKEN_2022_PROGRAM_ID).amount:0n;assert.equal(to.amount-amount,units(phase.payout.amountBaseUnits));}
 const newAccounts=phase.kind==='setup'?[c.reserve,c.cycle]:[phase.payout.payment,phase.payout.destination];let rent=0n;
 for(const address of newAccounts){const post=after.get(address),pre=before.map.get(address);assert(post&&Number.isSafeInteger(post.lamports)&&post.lamports>=0);const old=pre?.lamports||0;assert(Number.isSafeInteger(old)&&old>=0);assert(post.lamports>=old);rent+=BigInt(post.lamports-old);}
 assert((await connection.isBlockhashValid(recent.blockhash,{commitment:'finalized'})).value);
 const balance=before.map.get(A.owner)?.lamports;assert(Number.isSafeInteger(balance)&&balance>=0);
 return{tx,maxCostLamports:String(BigInt(fee)+rent),feeLamports:String(fee),rentLamports:String(rent),payerBalance:balance,blockhash:recent.blockhash,lastValidBlockHeight:recent.lastValidBlockHeight,beforeSlot:before.slot};
}
async function bounded(work,end){const left=end-Date.now();assert(left>0,'Receipt deadline elapsed');let timer;try{return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Receipt deadline elapsed')),left);})]);}finally{clearTimeout(timer);}}
async function receipt(connection,phase,row,{once=false,timeout=90000,resend}={}){
 const end=Date.now()+timeout;let nextResend=Date.now()+10000,resendAttempts=0;while(Date.now()<end){
  const status=(await bounded(()=>connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true}),end)).value?.[0];
  if(status?.confirmationStatus==='finalized'){assert.equal(status.err,null,'Phase failed at finalized commitment');const tx=await bounded(()=>connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0}),end);if(tx)return verifyCyclePhaseReceipt({phase,row,receipt:tx});}
  if(once)throw Error('Phase is not finalized');
  if(status===null&&resend&&Date.now()>=nextResend&&resendAttempts<5){resendAttempts++;nextResend=Date.now()+10000;try{if(await bounded(resend,end)===false)resendAttempts=5;}catch{/* Only this same signed wire may be attempted again. */}}
  await new Promise(r=>setTimeout(r,Math.min(1000,Math.max(0,end-Date.now()))));
 }throw Error('Phase remains verification-pending');
}
// The signed journal is already durable. No remote reads or further filesystem
// work may delay this broadcast; ambiguity is recovered through this exact wire.
export async function broadcastSavedCyclePhase({phase,row,connection,spent,owner=A.owner}){
 requireSavedCycleWire({phase,row,owner});checkCompensationBudget({spent,next:row.maxCostLamports,cap:A.cap});
 const signature=await connection.sendRawTransaction(Buffer.from(row.wire,'base64'),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});
 assert.equal(signature,row.signature);return signature;
}
export async function resendSavedCycleIfValid({phase,row,connection,spent,owner=A.owner}){
 requireSavedCycleWire({phase,row,owner});assert(typeof row.blockhash==='string');const validity=await connection.isBlockhashValid(row.blockhash,{commitment:'finalized'});
 if(validity.value!==true)return false;await broadcastSavedCyclePhase({phase,row,connection,spent,owner});return true;
}
export async function executeCycleCompensation({plan,journalDir,connection,authority}){
 const phases=validateCycleCompensationPlan(plan);assert.equal(String(authority.publicKey),A.owner);assert.equal(resolve(journalDir),A.journalDir);
 await directory(journalDir);const lock=join(journalDir,'execution.lock'),handle=await open(lock,'wx',0o600);
 try{
  await handle.writeFile(JSON.stringify({planHash:A.hash,pid:process.pid,startedAt:new Date().toISOString()}));await handle.sync();await syncDir(journalDir);
  const plans=join(journalDir,'plans'),root=join(plans,A.hash),dir=join(root,'phases');await directory(plans);await directory(root);await directory(dir);
  const records=new Map(),proofs=new Map(),archives=new Map(),expiredRoot=join(root,'expired');await directory(expiredRoot);
  for(const file of await readdir(dir)){assert(/^[a-f0-9]{64}\.json$/.test(file),'Unknown phase journal requires investigation');const row=JSON.parse(await readFile(join(dir,file),'utf8')),phase=phases.find(p=>p.id===row.phaseId);assert(phase&&file===phase.id+'.json');assert.equal(row.planHash,A.hash);requireSavedCycleWire({phase,row});records.set(phase.id,row);}
  const reference=(body,archivePath)=>({signature:body.signature,maxCostLamports:body.maxCostLamports,archivePath,archiveHash:cycleDigest(JSON.stringify(body)),negativeProofHash:cycleDigest(JSON.stringify(body.negativeProof))});
  for(const phaseId of await readdir(expiredRoot)){const phase=phases.find(p=>p.id===phaseId);assert(phase?.kind==='payout','Unknown expired phase');const folder=join(expiredRoot,phaseId);assert((await lstat(folder)).isDirectory()&&!(await lstat(folder)).isSymbolicLink());
   for(const file of await readdir(folder)){assert(/^[1-9A-HJ-NP-Za-km-z]{64,88}\.json$/.test(file));const body=JSON.parse(await readFile(join(folder,file),'utf8'));assert.equal(file,body.signature+'.json');assert.equal(body.planHash,A.hash);assert.equal(body.status,'expired-unlanded');assert(!archives.has(body.signature));validateExpiredCycleProof({phase,row:body,proof:body.negativeProof});archives.set(body.signature,{...body,_reference:reference(body,'plans/'+A.hash+'/expired/'+phaseId+'/'+file)});}
  }
  for(const row of records.values()){const entries=row.expiredAttempts||[];assert(Array.isArray(entries));assert.equal(new Set(entries.map(p=>p.signature)).size,entries.length);
   entries.forEach((item,i)=>{const old=archives.get(item.signature);assert(old&&old.phaseId===row.phaseId);assert.deepEqual(item,old._reference);assert.deepEqual(old.previousAttemptSignatures,entries.slice(0,i).map(e=>e.signature));});
   if(row.status==='replacement-authorized')assert.equal(entries.at(-1)?.signature,row.signature);else assert(!entries.some(e=>e.signature===row.signature));
  }
  for(const old of archives.values()){const current=records.get(old.phaseId);assert(current&&(current.signature===old.signature||(current.expiredAttempts||[]).some(e=>e.signature===old.signature)),'Orphan archive lost its active phase');}
  const reserveAll=async()=>{for(const p of phases.filter(p=>p.kind==='payout'))await reserveCompensationAllocations(journalDir,{batchId:p.id,recipients:[{id:p.payout.originalAllocationId,payment:p.payout.originalPayment}]},A.hash);};
  // A fully matched saved receipt, not a row status or a current balance, owns a
  // completed allocation. Reconcile all saved phases before deriving liabilities.
  for(const p of phases){const row=records.get(p.id);if(!row)continue;try{const proof=await receipt(connection,p,row,{once:true,timeout:15000});assert(!archives.has(row.signature),'Expired attempt unexpectedly finalized');assert(units(proof.costLamports)<=units(row.maxCostLamports));proofs.set(p.id,proof);}catch(e){if(row.status==='finalized')throw e;}}
  await inspect(connection,plan,phases,proofs);await reserveAll();
  for(const [id,proof]of proofs){const row={...records.get(id),...proof,status:'finalized'};await persistCompensationJournal(join(dir,id+'.json'),row);records.set(id,row);}
  const liability=except=>cycleAttemptLiability({records,proofs,archives,except});
  for(const phase of phases){let record=records.get(phase.id);const path=join(dir,phase.id+'.json');
   const save=async row=>{assert.equal(row.phaseId,phase.id);assert.equal(row.planHash,A.hash);const prior=records.get(phase.id);if(prior){
     if(prior.status==='replacement-authorized'&&row.status!=='replacement-authorized')assert(row.signature!==prior.signature&&row.wire!==prior.wire,'Replacement must use a fresh blockhash-only wire');
     const before=prior.expiredAttempts||[],after=row.expiredAttempts||[];assert.deepEqual(after.slice(0,before.length),before,'Attempt history was rewritten');
     if(row.signature!==prior.signature||row.wire!==prior.wire){assert.equal(prior.status,'replacement-authorized');assert(archives.has(prior.signature));assert.equal(before.at(-1)?.signature,prior.signature);assert.deepEqual(after,before);}
     else assert(after.length===before.length||row.status==='replacement-authorized'&&after.length===before.length+1&&after.at(-1).signature===prior.signature);
    }await persistCompensationJournal(path,row);records.set(phase.id,row);};
   if(record&&!proofs.has(phase.id)&&phase.kind==='payout'){
    let negative;try{negative=await proveExpiredCyclePayout({phase,row:record,connection,inspect:floor=>inspect(connection,plan,phases,proofs,floor),knownPaidAmount:String(paidByMint(phases,proofs).get(phase.cycle.mint)||0n),knownPaidPrefixIds:phases.filter(p=>p.kind==='payout'&&p.cycle.mint===phase.cycle.mint&&proofs.has(p.id)).map(p=>p.payout.originalAllocationId)});}catch(error){if(record.status==='replacement-authorized')throw error;}
    if(negative){await authorizeExpiredCycleReplacement({phase,row:record,proof:negative,save,archive:async body=>{
      const folder=join(expiredRoot,phase.id);await directory(folder);const archivePath='plans/'+A.hash+'/expired/'+phase.id+'/'+body.signature+'.json',absolute=join(journalDir,archivePath);
      const saved=await persistExpiredCycleArchive({phase,row:record,body,archivePath,read:async()=>{try{return JSON.parse(await readFile(absolute,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},write:value=>persistCompensationJournal(absolute,value)});
      archives.set(body.signature,{...saved.record,_reference:{signature:body.signature,maxCostLamports:body.maxCostLamports,...saved.reference}});return saved.reference;
     }});record=undefined;}
   }

   const result=await runCompensationBatch({record,
    prepare:async()=>{const q=await quotePhase(connection,plan,phases,phase,proofs);checkCompensationBudget({spent:String(liability(phase.id)),next:q.maxCostLamports,cap:A.cap});assert(BigInt(q.payerBalance)>=liability(phase.id)+units(q.maxCostLamports));await reserveAll();return q;},
    sign:async q=>{await signTransaction(q.tx,[authority]);const row={planHash:A.hash,phaseId:phase.id,kind:phase.kind,mint:phase.cycle.mint,wire:Buffer.from(q.tx.serialize()).toString('base64'),signature:bs58.encode(q.tx.signatures[0]),maxCostLamports:q.maxCostLamports,feeLamports:q.feeLamports,rentLamports:q.rentLamports,blockhash:q.blockhash,lastValidBlockHeight:q.lastValidBlockHeight,beforeSlot:q.beforeSlot,expiredAttempts:records.get(phase.id)?.expiredAttempts||[],signedAt:new Date().toISOString()};requireSavedCycleWire({phase,row});return row;},save,
    send:()=>broadcastSavedCyclePhase({phase,row:records.get(phase.id),connection,spent:String(liability(phase.id))}),
    verify:async row=>{const proof=proofs.get(phase.id)||await receipt(connection,phase,row,{resend:()=>resendSavedCycleIfValid({phase,row,connection,spent:String(liability(phase.id))})});assert(units(proof.costLamports)<=units(row.maxCostLamports));checkCompensationBudget({spent:String(liability(phase.id)),next:proof.costLamports,cap:A.cap});const prospective=new Map(proofs);prospective.set(phase.id,proof);await inspect(connection,plan,phases,prospective,proof.slot);return proof;},
   });
   proofs.set(phase.id,result);console.log(JSON.stringify({status:'finalized',phaseId:phase.id,kind:phase.kind,signature:result.signature,costLamports:result.costLamports,allocations:result.payments.length}));
  }
  assert.equal(proofs.size,81);const summary={status:'finalized',planHash:A.hash,allocations:78,phases:81,spentLamports:String([...proofs.values()].reduce((s,p)=>s+units(p.costLamports),0n)),actualSpentLamports:String([...proofs.values()].reduce((s,p)=>s+units(p.costLamports),0n)),abandonedLiabilityLamports:String([...archives.values()].reduce((s,a)=>s+units(a.maxCostLamports),0n)),budgetConsumedLamports:String(liability()),maxCostLamports:A.cap,basis:'explicitly-approved-retained-raw-bank-reconstructions-not-original-capture-archives',originalDeadlinesPreserved:true,checkedAt:new Date().toISOString()};await persistCompensationJournal(join(root,'summary.json'),summary);return summary;
 }finally{await handle.close();await unlink(lock);await syncDir(journalDir);}
}
async function main(){
 const args=process.argv.slice(2),o={};for(let i=0;i<args.length;i++){const k=args[i];if(['--execute','--accept-reconstructed-snapshots'].includes(k))o[k]=true;else if(['--plan','--journal-dir','--expected-plan-hash','--max-cost-lamports'].includes(k)){assert(args[i+1]&&!args[i+1].startsWith('--'));o[k]=args[++i];}else throw Error('Unknown cycle compensation option');}
 assert(o['--execute']&&o['--accept-reconstructed-snapshots']&&o['--plan'],'Explicit execution and reconstruction-basis acceptance are required');assert.equal(o['--expected-plan-hash'],A.hash);assert.equal(o['--max-cost-lamports'],A.cap);const journalDir=resolve(o['--journal-dir']||A.journalDir);assert.equal(journalDir,A.journalDir);
 const plan=JSON.parse(await readFile(resolve(o['--plan']),'utf8'));validateCycleCompensationPlan(plan);loadServerEnvironment();assert.equal(process.env.SOLANA_CLUSTER,'devnet');assertNoLocalKeys();
 const authority=createRemoteSigner()?.handle('authority')||(process.env.FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH?Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(process.env.FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH,'utf8')))):Keypair.fromSecretKey(bs58.decode(process.env.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY||'')));assert.equal(String(authority.publicKey),A.owner);
 const rpc=process.env.SOLANA_RPC_URL||(await readFile(process.env.SOLANA_RPC_URL_FILE,'utf8')).trim(),connection=new Connection(rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(u,init)=>fetch(u,{...init,signal:AbortSignal.timeout(15000)})});
 console.log(JSON.stringify(await executeCycleCompensation({plan,journalDir,connection,authority})));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error(JSON.stringify({status:'stopped',errorType:e.name,reason:String(e.message).replace(/https?:\/\/[^\s]+/g,'[private-rpc]').slice(0,240),...(typeof e.code==='number'||typeof e.code==='string'?{code:String(e.code).replace(/https?:\/\/[^\s]+/g,'[private-rpc]').slice(0,80)}:{}),message:'Preserve the separate phase journals. No replacement transaction is authorized for an ambiguous phase.'}));process.exitCode=1;});
