// Approved one-off Devnet compensation. No original policy or deadline changes.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,open,rename,unlink,readdir,lstat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Connection,PublicKey,Keypair,Transaction,VersionedTransaction,TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction,createTransferCheckedInstruction,unpackMint,unpackAccount} from '@solana/spl-token';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {loadServerEnvironment} from '../server/environment.mjs';
import {createRemoteSigner,assertNoLocalKeys} from '../server/remote-signer.mjs';
import {signTransaction} from '../server/transaction-signing.mjs';
import {readProgramDataEvidence,DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
import {validateCompensationPlan,runCompensationBatch,checkCompensationBudget,verifyCompensationReceipt} from '../server/community-compensation.mjs';
export const APPROVAL={hash:'85d31491d5f99b027542d7cb6d1c4ef6b54d055428885dc5106103c3a7d4b0a4',
 owner:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',program:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
 programHash:'8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0',cap:'100000000',allocations:126,
 journalDir:'/app/data/devnet-community-compensation'};
const hash=value=>createHash('sha256').update(value).digest('hex');
const pub=value=>new PublicKey(value),uint=value=>{assert(/^(0|[1-9]\d*)$/.test(String(value)));return BigInt(value);};
async function syncDirectory(path){try{const f=await open(path,'r');try{await f.sync();}finally{await f.close();}}catch(e){if(process.platform!=='win32')throw e;}}
export async function persistCompensationJournal(path,value){
 const temp=path+'.'+randomUUID()+'.tmp';await mkdir(dirname(path),{recursive:true,mode:0o700});
 const file=await open(temp,'wx',0o600);try{await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}
 await rename(temp,path);await syncDirectory(dirname(path));
}
export async function reserveCompensationAllocations(root,batch,planHash){
 const directory=join(root,'allocations');await mkdir(directory,{recursive:true,mode:0o700});await syncDirectory(root);
 for(const row of batch.recipients){
  const path=join(directory,hash(APPROVAL.program+':'+row.payment)+'.json');
  const expected={originalId:row.id,payment:row.payment,planHash,batchId:batch.batchId};
  let file;
  try{file=await open(path,'wx',0o600);await file.writeFile(JSON.stringify(expected));await file.sync();}
  catch(e){if(e.code!=='EEXIST')throw e;assert.deepEqual(JSON.parse(await readFile(path,'utf8')),expected,'Original allocation already reserved by another plan or batch');}
  finally{if(file)await file.close();}
  await syncDirectory(directory);
 }
}
export function buildCompensationTransaction({batch,owner,program,decimals,blockhash}){
 owner=pub(owner);const mint=pub(batch.mint),source=getAssociatedTokenAddressSync(mint,owner,true,program);
 assert.equal(String(source),batch.sourceTokenAccount,'Noncanonical source ATA');
 const tx=new Transaction({feePayer:owner,recentBlockhash:blockhash});
 for(const row of batch.recipients){
  assert.equal(row.mint,batch.mint);const recipient=pub(row.recipient),destination=getAssociatedTokenAddressSync(mint,recipient,true,program);
  assert.equal(String(destination),row.destinationTokenAccount,'Noncanonical destination ATA');
  tx.add(createAssociatedTokenAccountIdempotentInstruction(owner,destination,recipient,mint,program),
   createTransferCheckedInstruction(source,mint,destination,owner,uint(row.amountBaseUnits),decimals,[],program));
 }
 tx.add(new TransactionInstruction({programId:pub('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),keys:[],data:Buffer.from('funded-devnet-recovery:'+batch.batchId)}));
 const vtx=new VersionedTransaction(tx.compileMessage());assert(vtx.serialize().length<=1232);return vtx;
}
export function validateSavedCompensationWire({row,batch,owner,program,decimals}){
 assert.equal(row.batchId,batch.batchId);assert(typeof row.wire==='string'&&row.wire.length<2000);
 const bytes=Buffer.from(row.wire,'base64');assert.equal(bytes.toString('base64'),row.wire);
 const tx=VersionedTransaction.deserialize(bytes),blockhash=tx.message.recentBlockhash;
 const expected=buildCompensationTransaction({batch,owner,program,decimals,blockhash});
 assert(Buffer.from(tx.message.serialize()).equals(Buffer.from(expected.message.serialize())),'Saved instructions differ from approval');
 assert.equal(tx.signatures.length,1);assert.equal(tx.message.header.numRequiredSignatures,1);
 assert(nacl.sign.detached.verify(tx.message.serialize(),tx.signatures[0],pub(owner).toBytes()),'Saved signature is invalid');
 assert.equal(bs58.encode(tx.signatures[0]),row.signature);return row;
}
async function readJson(path){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function accountsAt(connection,addresses,floor=0){
 const map=new Map();let slot=floor;const unique=[...new Set(addresses)];
 for(let at=0;at<unique.length;at+=100){const keys=unique.slice(at,at+100),bank=await connection.getMultipleAccountsInfoAndContext(keys.map(pub),{commitment:'finalized',minContextSlot:slot});
  assert(Number.isSafeInteger(bank.context.slot)&&bank.context.slot>=slot);assert.equal(bank.value.length,keys.length);slot=bank.context.slot;
  bank.value.forEach((a,i)=>map.set(keys[i],a));}
 return{map,slot};
}
function tokenAccount(info,address,mint,owner,program){
 assert(info&&info.owner.equals(program),'Token account program differs');const account=unpackAccount(pub(address),info,program);
 assert(account.isInitialized&&!account.isFrozen);assert(account.mint.equals(pub(mint))&&account.owner.equals(pub(owner)),'Token account ownership differs');
 assert.equal(account.delegate,null,'Delegated source/destination account is unsupported');return account;
}
export function validateClosedOriginalDrop({info,address,row,clock}){
 assert(info?.owner.equals(pub(APPROVAL.program)));const d=Buffer.from(info.data);
 assert(d.length>=350&&d.subarray(0,8).equals(createHash('sha256').update('account:CommunityDrop').digest().subarray(0,8)));
 assert(pub(d.subarray(8,40)).equals(pub(APPROVAL.owner)),'Original protocol authority differs');
 assert(pub(d.subarray(104,136)).equals(pub(row.mint)));assert(pub(d.subarray(72,104)).equals(pub(APPROVAL.owner)));
 assert.equal(d.subarray(168,200).toString('hex'),row.originalRoot);assert.equal(d.subarray(200,232).toString('hex'),row.originalSnapshotHash);
 assert.equal(Number(d.readBigInt64LE(336)),row.originalExpiresAt);assert(row.originalExpiresAt<clock&&d[348]===1);
 const [expected]=PublicKey.findProgramAddressSync([Buffer.from('community-drop-v1'),d.subarray(8,40),d.subarray(104,136)],pub(APPROVAL.program));
 assert.equal(String(expected),address);assert(d.readBigUInt64LE(320)<=d.readBigUInt64LE(312));return d;
}
async function inspectPlan(connection,rows,batches,paid){
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
 const evidence=await readProgramDataEvidence(connection,pub(APPROVAL.program));assert(evidence.account?.executable);assert.equal(evidence.sha256,APPROVAL.programHash);
 const mints=[...new Set(rows.map(r=>r.mint))],drops=[...new Set(rows.map(r=>r.originalDrop))];
 const first=await accountsAt(connection,[...mints,...drops]),metadata=new Map(),dropAccounts=[];
 for(const mint of mints){const info=first.map.get(mint);assert(info&&(info.owner.equals(TOKEN_PROGRAM_ID)||info.owner.equals(TOKEN_2022_PROGRAM_ID)));
  const data=unpackMint(pub(mint),info,info.owner);assert(data.isInitialized);metadata.set(mint,{program:info.owner,decimals:data.decimals});}
 const clock=await connection.getBlockTime(first.slot);assert(Number.isSafeInteger(clock));
 for(const address of drops){const r=rows.find(r=>r.originalDrop===address);
  validateClosedOriginalDrop({info:first.map.get(address),address,row:r,clock});
  for(const row of rows.filter(x=>x.originalDrop===address)){assert.equal(row.originalRoot,r.originalRoot);assert.equal(row.originalSnapshotHash,r.originalSnapshotHash);assert.equal(row.originalExpiresAt,r.originalExpiresAt);
   const [payment]=PublicKey.findProgramAddressSync([Buffer.from('community-pay-v1'),pub(address).toBuffer(),pub(row.recipient).toBuffer()],pub(APPROVAL.program));assert.equal(String(payment),row.payment);}
  dropAccounts.push({address:String(getAssociatedTokenAddressSync(pub(r.mint),pub(address),true,metadata.get(r.mint).program)),mint:r.mint,drop:address});
 }
 const bank=await accountsAt(connection,[...batches.map(b=>b.sourceTokenAccount),...rows.map(r=>r.destinationTokenAccount),...rows.map(r=>r.payment),...dropAccounts.map(r=>r.address)],first.slot);
 const remaining=new Map();for(const r of rows)if(!paid.has(r.id))remaining.set(r.mint,(remaining.get(r.mint)||0n)+uint(r.amountBaseUnits));
 for(const batch of batches){const {program}=metadata.get(batch.mint),expected=String(getAssociatedTokenAddressSync(pub(batch.mint),pub(APPROVAL.owner),true,program));
  assert.equal(batch.sourceTokenAccount,expected);const account=tokenAccount(bank.map.get(expected),expected,batch.mint,APPROVAL.owner,program);assert(account.amount>=(remaining.get(batch.mint)||0n),'Returned reserve cannot cover every unpaid original allocation');
  assert.equal(batch.amountBaseUnits,String(batch.recipients.reduce((s,r)=>s+uint(r.amountBaseUnits),0n)));}
 for(const r of rows){assert.equal(bank.map.get(r.payment),null,'Original allocation was already paid');const {program}=metadata.get(r.mint);
  assert.equal(r.destinationTokenAccount,String(getAssociatedTokenAddressSync(pub(r.mint),pub(r.recipient),true,program)));
  if(bank.map.get(r.destinationTokenAccount))tokenAccount(bank.map.get(r.destinationTokenAccount),r.destinationTokenAccount,r.mint,r.recipient,program);}
 for(const r of dropAccounts)assert.equal(tokenAccount(bank.map.get(r.address),r.address,r.mint,r.drop,metadata.get(r.mint).program).amount,0n);
 return{...bank,metadata};
}
async function withDeadline(work,end){let timer;const left=end-Date.now();assert(left>0,'Finalized receipt deadline exhausted');
 try{return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Finalized receipt deadline exhausted')),left);})]);}finally{clearTimeout(timer);}}
async function receiptProof(connection,row,batch,decimals,pollMs=1000,timeoutMs=90000,once=false){
 const end=Date.now()+timeoutMs;
 while(Date.now()<end){
  const status=(await withDeadline(()=>connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true}),end)).value?.[0];
  if(status?.confirmationStatus==='finalized'){assert.equal(status.err,null,'Compensation transaction finalized with an error');
   const receipt=await withDeadline(()=>connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0}),end);
   if(receipt)return verifyCompensationReceipt({receipt,wire:row.wire,batch,owner:APPROVAL.owner,decimals});}
  if(once)throw Error('Compensation is not yet finalized');
  await new Promise(r=>setTimeout(r,Math.min(pollMs,Math.max(0,end-Date.now()))));
 }
 throw Error('Compensation remains verification-pending');
}
export async function executeCompensation({plan,journalDir,connection,authority}){
 const rows=validateCompensationPlan(plan,{expectedHash:APPROVAL.hash,sourceOwner:APPROVAL.owner,expectedAllocations:APPROVAL.allocations});
 assert.equal(plan.cluster,'devnet');assert(plan.originalDeadlinesPreserved===true);assert.equal(String(authority.publicKey),APPROVAL.owner);
 assert.equal(new Set(rows.map(r=>r.payment)).size,rows.length);assert.equal(new Set(plan.batches.map(b=>b.batchId)).size,plan.batches.length);
 await mkdir(journalDir,{recursive:true,mode:0o700});await syncDirectory(dirname(journalDir));assert(!(await lstat(journalDir)).isSymbolicLink());
 const lock=join(journalDir,'execution.lock'),lockFile=await open(lock,'wx',0o600);
 try{
  await lockFile.writeFile(JSON.stringify({pid:process.pid,planHash:APPROVAL.hash,startedAt:new Date().toISOString()}));await lockFile.sync();await syncDirectory(journalDir);
  const directory=join(journalDir,'batches');await mkdir(directory,{recursive:true,mode:0o700});await syncDirectory(journalDir);
  const records=new Map(),paid=new Set(),verified=new Map();
  for(const name of await readdir(directory)){assert(/^[a-f0-9]{64}\.json$/.test(name),'Unknown batch journal requires investigation');const row=await readJson(join(directory,name));
   assert.equal(row.planHash,APPROVAL.hash);assert.equal(name,row.batchId+'.json');assert(plan.batches.some(b=>b.batchId===row.batchId));records.set(row.batchId,row);}
  // Validate every saved wire and recover landed receipts before calculating
  // whole-unpaid balances; an RPC gap never authorizes a fresh signature.
  const mintBank=await accountsAt(connection,[...new Set(rows.map(r=>r.mint))]),metadata=new Map();
  for(const mint of new Set(rows.map(r=>r.mint))){const info=mintBank.map.get(mint);assert(info&&(info.owner.equals(TOKEN_PROGRAM_ID)||info.owner.equals(TOKEN_2022_PROGRAM_ID)));
   const data=unpackMint(pub(mint),info,info.owner);metadata.set(mint,{program:info.owner,decimals:data.decimals});}
  for(const batch of plan.batches){const row=records.get(batch.batchId);if(!row)continue;
   validateSavedCompensationWire({row,batch,owner:APPROVAL.owner,...metadata.get(batch.mint)});await reserveCompensationAllocations(journalDir,batch,APPROVAL.hash);
   try{const proof=await receiptProof(connection,row,batch,metadata.get(batch.mint).decimals,100,15000,true);assert(uint(proof.costLamports)<=uint(row.maxCostLamports));
    const finalized={...row,...proof,status:'finalized'};await persistCompensationJournal(join(directory,batch.batchId+'.json'),finalized);records.set(batch.batchId,finalized);
    verified.set(batch.batchId,proof);for(const p of proof.payments)paid.add(p.id);}
   catch(e){if(row.status==='finalized')throw e;}
  }
  const liability=except=>[...records].filter(([id])=>id!==except).reduce((sum,[id,row])=>sum+uint(verified.get(id)?.costLamports??row.maxCostLamports),0n);
  const ordered=[...plan.batches].sort((a,b)=>Number(records.has(b.batchId))-Number(records.has(a.batchId)));
  for(const batch of ordered){
   const path=join(directory,batch.batchId+'.json'),existing=records.get(batch.batchId);let prepared;
   const save=async row=>{assert.equal(row.batchId,batch.batchId);assert.equal(row.planHash,APPROVAL.hash);const prior=records.get(batch.batchId);
    if(prior){assert.equal(row.wire,prior.wire);assert.equal(row.signature,prior.signature);}await persistCompensationJournal(path,row);records.set(batch.batchId,row);};
   const result=await runCompensationBatch({record:existing,
    prepare:async()=>{
     const observed=await inspectPlan(connection,rows,plan.batches,paid),meta=observed.metadata.get(batch.mint),recent=await connection.getLatestBlockhash('finalized');
     const transaction=buildCompensationTransaction({batch,owner:APPROVAL.owner,...meta,blockhash:recent.blockhash});
     const fee=(await connection.getFeeForMessage(transaction.message,'finalized')).value;assert(Number.isSafeInteger(fee)&&fee>=0);
     const sim=await connection.simulateTransaction(transaction,{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',accounts:{encoding:'base64',addresses:[batch.sourceTokenAccount,...batch.recipients.map(r=>r.destinationTokenAccount)]}});
     assert.equal(sim.value.err,null,'Fresh unsigned compensation simulation failed');const after=sim.value.accounts;assert(after&&after.length===batch.recipients.length+1);
     const total=batch.recipients.reduce((s,r)=>s+uint(r.amountBaseUnits),0n);assert.equal(observed.map.get(batch.sourceTokenAccount).data.readBigUInt64LE(64)-Buffer.from(after[0].data[0],'base64').readBigUInt64LE(64),total);
     let rent=0n;for(const [at,r] of batch.recipients.entries()){const before=observed.map.get(r.destinationTokenAccount),post=after[at+1];assert(post&&Number.isSafeInteger(post.lamports));
      assert.equal(Buffer.from(post.data[0],'base64').readBigUInt64LE(64)-(before?before.data.readBigUInt64LE(64):0n),uint(r.amountBaseUnits));if(!before)rent+=BigInt(post.lamports);}
     const maxCostLamports=String(BigInt(fee)+rent);checkCompensationBudget({spent:String(liability(batch.batchId)),next:maxCostLamports,cap:APPROVAL.cap});
     assert(BigInt(await connection.getBalance(pub(APPROVAL.owner),'finalized'))>=liability(batch.batchId)+uint(maxCostLamports));
     assert((await connection.isBlockhashValid(recent.blockhash,{commitment:'finalized'})).value);await reserveCompensationAllocations(journalDir,batch,APPROVAL.hash);
     prepared={transaction,meta,blockhash:recent.blockhash,lastValidBlockHeight:recent.lastValidBlockHeight,maxCostLamports};return prepared;
    },
    sign:async work=>{await signTransaction(work.transaction,[authority]);const wire=Buffer.from(work.transaction.serialize()).toString('base64');
     const row={planHash:APPROVAL.hash,batchId:batch.batchId,signature:bs58.encode(work.transaction.signatures[0]),wire,blockhash:work.blockhash,lastValidBlockHeight:work.lastValidBlockHeight,maxCostLamports:work.maxCostLamports,signedAt:new Date().toISOString()};
     validateSavedCompensationWire({row,batch,owner:APPROVAL.owner,...work.meta});return row;},save,
    send:async wire=>{
     const row=records.get(batch.batchId);validateSavedCompensationWire({row,batch,owner:APPROVAL.owner,...metadata.get(batch.mint)});
     await reserveCompensationAllocations(journalDir,batch,APPROVAL.hash);checkCompensationBudget({spent:String(liability(batch.batchId)),next:row.maxCostLamports,cap:APPROVAL.cap});
     if(existing&&!verified.has(batch.batchId))await inspectPlan(connection,rows,plan.batches,paid);
     const signature=await connection.sendRawTransaction(Buffer.from(wire,'base64'),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});assert.equal(signature,row.signature);
    },
    verify:async row=>{const proof=verified.get(batch.batchId)||await receiptProof(connection,row,batch,metadata.get(batch.mint).decimals);
     assert(uint(proof.costLamports)<=uint(row.maxCostLamports),'Actual compensation cost exceeds reserved maximum');checkCompensationBudget({spent:String(liability(batch.batchId)),next:proof.costLamports,cap:APPROVAL.cap});return proof;},
   });
   verified.set(batch.batchId,result);for(const p of result.payments)paid.add(p.id);
   console.log(JSON.stringify({phase:'finalized',batchId:batch.batchId,signature:result.signature,allocations:batch.recipients.length,costLamports:result.costLamports}));
  }
  const summary={status:'finalized',planHash:APPROVAL.hash,allocations:paid.size,spentLamports:String(liability()),maxCostLamports:APPROVAL.cap,checkedAt:new Date().toISOString()};
  assert.equal(paid.size,APPROVAL.allocations);await persistCompensationJournal(join(journalDir,'summary.json'),summary);return summary;
 }finally{await lockFile.close();await unlink(lock);await syncDirectory(journalDir);}
}
async function main(){
 const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i++){const flag=args[i];if(flag==='--execute')options.execute=true;else if(['--plan','--journal-dir','--expected-plan-hash','--max-cost-lamports'].includes(flag)){assert(args[i+1]&&!args[i+1].startsWith('--'));options[flag]=args[++i];}else throw Error('Unknown compensation argument');}
 assert(options.execute&&options['--plan'],'Explicit --execute and --plan are required');assert.equal(options['--expected-plan-hash'],APPROVAL.hash);assert.equal(options['--max-cost-lamports'],APPROVAL.cap);
 const journalDir=resolve(options['--journal-dir']||APPROVAL.journalDir);assert.equal(journalDir,APPROVAL.journalDir,'Use the single durable shared compensation journal');
 loadServerEnvironment();assert.equal(process.env.SOLANA_CLUSTER,'devnet');assertNoLocalKeys();
 const plan=JSON.parse(await readFile(resolve(options['--plan']),'utf8'));
 const authority=createRemoteSigner()?.handle('authority')||(process.env.FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH
  ?Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(process.env.FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH,'utf8'))))
  :Keypair.fromSecretKey(bs58.decode(process.env.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY||'')));
 assert(authority&&String(authority.publicKey)===APPROVAL.owner);
 const rpc=process.env.SOLANA_RPC_URL||await readFile(process.env.SOLANA_RPC_URL_FILE,'utf8').then(s=>s.trim());
 const connection=new Connection(rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(u,o)=>fetch(u,{...o,signal:AbortSignal.timeout(15000)})});
 console.log(JSON.stringify(await executeCompensation({plan,journalDir,connection,authority})));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error(JSON.stringify({status:'stopped',errorType:e.name,message:'Compensation stopped. Preserve the durable journal; investigate before resuming.'}));process.exitCode=1;});
