import test from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';
import{validateCompensationPlan,runCompensationBatch,checkCompensationBudget,verifyCompensationReceipt}from'../../server/community-compensation.mjs';
import{Keypair,Transaction,VersionedTransaction,SystemProgram}from'@solana/web3.js';import bs58 from'bs58';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){const recipients=[{id:'one',mint:'mint',recipient:'wallet',amountBaseUnits:'5'}];return{compensationPlanHash:hash(recipients),sourceOwner:'owner',missingAllocations:1,executionAuthorized:false,batches:[{batchId:createHash('sha256').update('one').digest('hex'),mint:'mint',recipients}]};}
const options=p=>({expectedHash:p.compensationPlanHash,sourceOwner:'owner',expectedAllocations:1});
test('compensation plan rejects changed recipient amounts and duplicate original allocation IDs',()=>{
 const p=fixture();assert.equal(validateCompensationPlan(p,options(p)).length,1);p.batches[0].recipients[0].amountBaseUnits='6';assert.throws(()=>validateCompensationPlan(p,options(p)));
 const q=fixture();q.batches[0].recipients.push({...q.batches[0].recipients[0]});q.missingAllocations=2;assert.throws(()=>validateCompensationPlan(q,{...options(q),expectedAllocations:2}));
});
test('compensation plan rejects changed source ownership and wrong batch identities',()=>{
 const p=fixture();assert.throws(()=>validateCompensationPlan(p,{...options(p),sourceOwner:'other'}));p.batches[0].batchId='different';assert.throws(()=>validateCompensationPlan(p,options(p)));
});
test('compensation budget reserves the whole next batch before signing',()=>{
 assert.equal(checkCompensationBudget({spent:'9',next:'1',cap:'10'}),10n);assert.throws(()=>checkCompensationBudget({spent:'9',next:'2',cap:'10'}));assert.throws(()=>checkCompensationBudget({spent:'-1',next:'1',cap:'10'}));
});
const signed={signature:'same-signature',wire:'same-signed-wire',status:'signed'};
function harness(overrides={}){const calls=[];return{calls,prepare:async()=>{calls.push('prepare');return{};},sign:async()=>{calls.push('sign');return signed;},save:async row=>{calls.push('save:'+row.status);},send:async wire=>{calls.push('send:'+wire);},verify:async row=>{calls.push('verify:'+row.signature);return{signature:row.signature,costLamports:'2'};},...overrides};}
test('compensation journals signed bytes before broadcast and finalized proof before paid',async()=>{
 const h=harness();await runCompensationBatch(h);assert.deepEqual(h.calls,['prepare','sign','save:signed','send:same-signed-wire','verify:same-signature','save:finalized']);
});
test('failed signed-journal persistence prevents every broadcast',async()=>{
 let sends=0;const h=harness({save:async()=>{throw Error('disk-full');},send:async()=>sends++});await assert.rejects(runCompensationBatch(h),/disk-full/);assert.equal(sends,0);
});
test('ambiguous broadcast recovers the exact saved signature without preparing or signing again',async()=>{
 const h=harness({record:signed,send:async()=>{h.calls.push('ambiguous-send');throw Error('timeout');}});const r=await runCompensationBatch(h);assert.equal(r.signature,signed.signature);assert.deepEqual(h.calls,['ambiguous-send','verify:same-signature','save:finalized']);
});
test('unavailable finality leaves the exact signed attempt pending and stops execution',async()=>{
 const rows=[];const h=harness({record:signed,save:async row=>rows.push(row),verify:async()=>{throw Error('RPC unavailable');}});await assert.rejects(runCompensationBatch(h),/RPC unavailable/);assert.equal(rows.at(-1).status,'verification-pending');assert.equal(rows.at(-1).wire,signed.wire);assert(!h.calls.includes('sign'));
});
test('a saved finalized batch is reverified and never rebroadcast or resigned',async()=>{
 const h=harness({record:{...signed,status:'finalized'}});await runCompensationBatch(h);assert.deepEqual(h.calls,['verify:same-signature','save:finalized']);
});
test('an incomplete signed journal cannot authorize a fresh transaction',async()=>{
 const h=harness({record:{signature:'saved-without-wire'}});await assert.rejects(runCompensationBatch(h));assert.equal(h.calls.length,0);
});
function receiptFixture(){
 const payer=Keypair.generate(),source=Keypair.generate().publicKey,destination=Keypair.generate().publicKey,recipient=Keypair.generate().publicKey,mint=Keypair.generate().publicKey;
 const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()});tx.add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:source,lamports:1}),SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:destination,lamports:1}));tx.sign(payer);
 const wire=Buffer.from(tx.serialize()).toString('base64'),vtx=VersionedTransaction.deserialize(Buffer.from(wire,'base64')),keys=vtx.message.getAccountKeys();
 const index=key=>Array.from({length:keys.length},(_,i)=>String(keys.get(i))).indexOf(String(key));
 const balance=(key,amount,owner)=>({accountIndex:index(key),mint:String(mint),owner:String(owner),uiTokenAmount:{amount,decimals:6}});
 return{owner:payer.publicKey,wire,batch:{mint:String(mint),sourceTokenAccount:String(source),recipients:[{id:'original',recipient:String(recipient),destinationTokenAccount:String(destination),amountBaseUnits:'5'}]},receipt:{slot:1,transaction:{signatures:[bs58.encode(vtx.signatures[0])],message:vtx.message},meta:{err:null,fee:5000,preBalances:[100000,1,1,1],postBalances:[95000,1,1,1],preTokenBalances:[balance(source,'10',payer.publicKey),balance(destination,'1',recipient)],postTokenBalances:[balance(source,'5',payer.publicKey),balance(destination,'6',recipient)]}}};
}
test('compensation proof requires exact signed message, signature and recipient/source token deltas',()=>{
 const f=receiptFixture();assert.equal(verifyCompensationReceipt(f).costLamports,'5000');
 f.receipt.meta.postTokenBalances[1].uiTokenAmount.amount='5';assert.throws(()=>verifyCompensationReceipt(f));
 const g=receiptFixture();g.receipt.transaction.signatures[0]=bs58.encode(Buffer.alloc(64,4));assert.throws(()=>verifyCompensationReceipt(g));
 const h=receiptFixture();h.receipt.meta.postTokenBalances[0].mint=String(Keypair.generate().publicKey);assert.throws(()=>verifyCompensationReceipt(h));
});
test('compensation proof rejects failed transactions, missing source balances and unexplained missing recipient pre-state',()=>{
 const f=receiptFixture();f.receipt.meta.err={InstructionError:[0,'failed']};assert.throws(()=>verifyCompensationReceipt(f));
 const g=receiptFixture();g.receipt.meta.preTokenBalances.shift();assert.throws(()=>verifyCompensationReceipt(g));
 const h=receiptFixture();h.receipt.meta.preTokenBalances.pop();assert.throws(()=>verifyCompensationReceipt(h));
});
test('compensation token source owner can be an explicit vault while payer signatures and recipient owners stay exact',()=>{
 const f=receiptFixture(),vault=Keypair.generate().publicKey;f.receipt.meta.preTokenBalances[0].owner=String(vault);f.receipt.meta.postTokenBalances[0].owner=String(vault);
 assert.throws(()=>verifyCompensationReceipt(f));assert.equal(verifyCompensationReceipt({...f,sourceTokenOwner:vault}).costLamports,'5000');
 assert.throws(()=>verifyCompensationReceipt({...f,sourceTokenOwner:Keypair.generate().publicKey}));
 f.receipt.meta.postTokenBalances[1].owner=String(vault);assert.throws(()=>verifyCompensationReceipt({...f,sourceTokenOwner:vault}));
});
