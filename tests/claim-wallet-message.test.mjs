import test from'node:test';import assert from'node:assert/strict';
import{ComputeBudgetProgram,Keypair,SystemProgram,Transaction}from'@solana/web3.js';
import{inspectClaimWalletMessage}from'../launch-wallet-message.js';
function fixture(){const wallet=Keypair.generate(),authority=Keypair.generate();
 const transaction=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
  .add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:wallet.publicKey,lamports:2448848}));
 return{transaction,copy:()=>Transaction.from(transaction.serialize({requireAllSignatures:false}))};}
const inspect=(a,b)=>inspectClaimWalletMessage(a.serializeMessage(),b.serializeMessage());
const limit=n=>ComputeBudgetProgram.setComputeUnitLimit({units:n}),price=n=>ComputeBudgetProgram.setComputeUnitPrice({microLamports:n});
test('claim inspector permits only a bounded network prefix and reports total fee',()=>{
 const f=fixture(),signed=f.copy();signed.instructions.unshift(limit(200000),price(1000));
 assert.equal(inspect(f.transaction,signed).ok,true);assert.equal(inspect(f.transaction,signed).priorityFeeLamports,200);
 assert.equal(inspect(f.transaction,f.transaction).priorityFeeLamports,0);
});
test('claim inspector audits total existing fee even for an unchanged original message',()=>{
 const f=fixture();f.transaction.instructions.unshift(limit(200000),price(1000));
 assert.equal(inspect(f.transaction,f.transaction).priorityFeeLamports,200);
 f.transaction.instructions[1]=price(25000001);assert.equal(inspect(f.transaction,f.transaction).code,'priority-fee-too-high');
});
test('claim inspector rejects malformed duplicate trailing and unsupported budgets',()=>{
 for(const budgets of [[limit(200000),limit(300000)],[price(1),price(2)],[limit(0)],[limit(1400001)],
  [ComputeBudgetProgram.requestHeapFrame({bytes:32768})],
  [Object.assign(limit(200000),{keys:[{pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:false}]})]]){
  const f=fixture();f.transaction.instructions.unshift(...budgets);assert.equal(inspect(f.transaction,f.transaction).ok,false);
 }
 const f=fixture();f.transaction.instructions.push(price(1));assert.equal(inspect(f.transaction,f.transaction).ok,false);
});
test('claim inspector retains exact business fields and priority rounding cap',()=>{
 const f=fixture();for(const mutate of [t=>{t.instructions[0].data[4]^=1;},t=>{t.feePayer=Keypair.generate().publicKey;},
  t=>{t.recentBlockhash=Keypair.generate().publicKey.toBase58();},t=>{t.instructions[0].keys[1].pubkey=Keypair.generate().publicKey;},
  t=>{t.instructions[0].keys[0].isWritable=false;}]){
  const t=f.copy();mutate(t);assert.equal(inspect(f.transaction,t).ok,false);
 }
 const at=f.copy();at.instructions.unshift(limit(1000000),price(5000000));assert.equal(inspect(f.transaction,at).priorityFeeLamports,5000000);
 const over=f.copy();over.instructions.unshift(limit(1000001),price(5000000));assert.equal(inspect(f.transaction,over).code,'priority-fee-too-high');
});
