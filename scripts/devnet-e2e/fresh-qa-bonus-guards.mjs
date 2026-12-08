import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Message,Transaction,VersionedTransaction,PublicKey,SystemProgram,ComputeBudgetProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {rewardAddresses,rewardReserveAddress} from '../../server/automatic-reward-chain.mjs';
import {SOL_ASSET_MINT} from '../../reward-merkle.js';

export const FRESH_BONUS_BUDGET=Object.freeze({maximumCostLamports:'5000000',minimumAuthorityLamports:'3000000000',maximumFeeLamports:'50000'});
const disc=name=>createHash('sha256').update('global:'+name).digest().subarray(0,8);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
export function freshQaBonusMap(ledger,name,{create=false}={}){
  assert(plain(ledger),'The persisted bonus ledger must be an object.');
  if(!Object.hasOwn(ledger,name)){if(create)ledger[name]={};else return {};}
  assert(plain(ledger[name]),`Malformed persisted ${name}; refuse financial work.`);return ledger[name];
}
export function freshQaBonusAttempts(ledger,context,hash){
  return Object.entries(freshQaBonusMap(ledger,'freshQaBonusTransactions')).filter(([key,row])=>{
    const selected=key.startsWith(context.source+':')||row?.source===context.source;
    if(selected){
      assert(plain(row)&&row.source===context.source&&key===`${context.source}:${row.signature}`,'Corrupt saved bonus attempt identity.');
      assert(row.hash===hash&&row.day===context.day&&row.mint===context.mint,'Saved bonus attempt belongs to another reviewed scope.');
      assert(['signed','finalized','failed-finalized'].includes(row.status),'Invalid saved bonus attempt status.');
      assert(/^[1-9]\d*$/.test(row.feeLamports)&&BigInt(row.feeLamports)<=BigInt(FRESH_BONUS_BUDGET.maximumFeeLamports)
        &&/^\d+$/.test(row.rentLamports)&&/^[1-9]\d*$/.test(row.maxCostLamports)
        &&BigInt(row.maxCostLamports)===BigInt(row.feeLamports)+BigInt(row.rentLamports)
        &&BigInt(row.maxCostLamports)<=BigInt(FRESH_BONUS_BUDGET.maximumCostLamports),'Invalid saved bonus attempt costs.');
    }
    return selected;
  });
}
export function validateFreshQaBonusAttempt(key,row,options){
  freshQaBonusAttempts({freshQaBonusTransactions:{[key]:row}},options.context,options.snapshot.hash);
  assert(typeof row.transactionBase64==='string'&&row.transactionBase64.length<=1644,'Missing or oversized saved bonus wire.');
  const wire=Buffer.from(row.transactionBase64,'base64');assert(wire.length>0&&wire.length<=1232&&wire.toString('base64')===row.transactionBase64,'Noncanonical saved bonus wire.');
  const tx=Transaction.from(wire);
  assert(tx.verifySignatures()&&tx.signature&&bs58.encode(tx.signature)===row.signature,'Saved bonus signature differs from its signed wire.');
  assert.equal(tx.recentBlockhash,row.blockhash);assert(Number.isSafeInteger(row.lastValidBlockHeight)&&row.lastValidBlockHeight>0);
  const checked=validateFreshQaBonusMessage(tx.serializeMessage(),options);assert.deepEqual(row.instructions,checked.kinds);
  return row;
}
export function validateFreshQaBonusMessage(bytes,{authority,programId,context,snapshot,manifest}){
  const message=Message.from(bytes),payer=new PublicKey(authority),program=new PublicKey(programId);
  assert.equal(message.header.numRequiredSignatures,1);assert(message.accountKeys[0].equals(payer));
  assert.equal(manifest.asset,'SOL');assert(manifest.leaves.length>0&&manifest.leaves.length<=32);
  assert(!manifest.leaves.some(leaf=>leaf.recipient===String(payer)),'The operating authority cannot receive a QA bitmap award.');
  const{vault,cycle}=rewardAddresses({programId,authority:payer,mint:context.mint,cycleId:manifest.cycleId});
  const reserve=rewardReserveAddress({programId,vault,asset:'SOL'});
  const router=PublicKey.findProgramAddressSync([Buffer.from('funded-fee-router-v1')],program)[0];
  const system=SystemProgram.programId,creates=new Map(),writable=new Set([String(payer)]),used=new Set([String(payer)]),leaves=new Set(),kinds=[];
  let compute=false;
  const match=(actual,expected)=>assert.deepEqual(actual,expected.map(String),'Reward instruction accounts differ from the reviewed scope.');
  for(const ix of message.instructions){
    const pid=message.accountKeys[ix.programIdIndex],data=Buffer.from(bs58.decode(ix.data));
    const keys=Array.from(ix.accounts,index=>String(message.accountKeys[index]));used.add(String(pid));keys.forEach(key=>used.add(key));
    if(pid.equals(ComputeBudgetProgram.programId)){
      assert(!compute&&keys.length===0&&data.length===5&&data[0]===2&&data.readUInt32LE(1)>0&&data.readUInt32LE(1)<=600000,'Only the bounded production compute limit is allowed.');
      compute=true;continue;
    }
    assert(pid.equals(program),'Only exact reviewed native reward instructions may be signed.');
    let create,size,name;
    if(data.equals(disc('initialize_reward_vault'))){
      match(keys,[payer,context.mint,vault,router,system]);create=vault;size=73;name='initialize_reward_vault';
    }else if(data.equals(Buffer.concat([disc('initialize_reward_reserve'),new PublicKey(SOL_ASSET_MINT).toBuffer()]))){
      match(keys,[payer,vault,reserve,router,system]);create=reserve;size=81;name='initialize_reward_reserve';
    }else if(data.equals(Buffer.concat([disc('create_bitmap_cycle'),Buffer.from(manifest.cycleId,'hex'),Buffer.from(manifest.root,'hex'),
      new PublicKey(SOL_ASSET_MINT).toBuffer(),u64(manifest.totalAmount),u64(snapshot.end),u64(snapshot.end),u32(manifest.leaves.length)]))){
      match(keys,[payer,vault,reserve,cycle,router,system]);create=cycle;size=178+Math.ceil(manifest.leaves.length/8);name='create_bitmap_cycle';writable.add(String(reserve));
    }else{
      assert(data.length>=24&&data.subarray(0,8).equals(disc('payout_bitmap_sol')),'Cleanup, legacy and unrelated reward instructions are forbidden.');
      const index=data.readUInt32LE(16),leaf=manifest.leaves.find(row=>row.index===index);
      assert(leaf&&!leaves.has(index)&&leaves.size<4,'A bounded reviewed recipient may be paid once per transaction.');
      match(keys,[payer,vault,reserve,cycle,leaf.recipient,system]);
      assert(data.equals(Buffer.concat([disc('payout_bitmap_sol'),u64(leaf.amount),u32(leaf.index),u32(leaf.proof.length),
        ...leaf.proof.map(hex=>Buffer.from(hex,'hex'))])),'Reward amount or Merkle proof differs from review.');
      leaves.add(index);[vault,reserve,cycle,leaf.recipient].forEach(key=>writable.add(String(key)));name='payout_bitmap_sol';
    }
    if(create){assert(!creates.has(String(create)));creates.set(String(create),{address:create,size});writable.add(String(create));}
    kinds.push(name);
  }
  assert(kinds.length>0);
  message.accountKeys.forEach((key,index)=>{assert(used.has(String(key)),'Unrelated message accounts are forbidden.');
    assert.equal(message.isAccountWritable(index),writable.has(String(key)),'Reward account permissions differ from review.');});
  return{message,creates:[...creates.values()],kinds};
}

export function createFreshQaBonusSignerGuard({authority,connection,rewardStore,context,snapshot,manifest,programId,beforeSign=async()=>{}}){
  assert(authority?.publicKey,'An existing reviewed authority signer is required.');
  const authorized=new Map();
  return{authority:{publicKey:authority.publicKey,remoteRole:authority.remoteRole,remoteSign:async(bytes,version)=>{
    assert.equal(version,'legacy');
    const checked=validateFreshQaBonusMessage(bytes,{authority:authority.publicKey,programId,context,snapshot,manifest});
    await beforeSign();
    const[fee,accounts,balance]=await Promise.all([connection.getFeeForMessage(checked.message,'confirmed'),
      checked.creates.length?connection.getMultipleAccountsInfo(checked.creates.map(row=>row.address),'finalized'):[],connection.getBalance(authority.publicKey,'confirmed')]);
    assert(Number.isSafeInteger(fee?.value)&&fee.value>0&&BigInt(fee.value)<=BigInt(FRESH_BONUS_BUDGET.maximumFeeLamports),'Reward fee exceeds its bounded quote.');
    assert(Array.isArray(accounts)&&accounts.length===checked.creates.length&&accounts.every(row=>row===null),'Creation rent must target absent reviewed accounts.');
    let rent=0n;for(const row of checked.creates){const amount=await connection.getMinimumBalanceForRentExemption(row.size,'finalized');assert(Number.isSafeInteger(amount)&&amount>=0);rent+=BigInt(amount);}
    const maximum=rent+BigInt(fee.value),ledger=await rewardStore.read();let committed=0n;
    for(const[key,row]of freshQaBonusAttempts(ledger,context,snapshot.hash)){
      validateFreshQaBonusAttempt(key,row,{authority:authority.publicKey,programId,context,snapshot,manifest});
      assert(row.status!=='signed','Reconcile the unresolved signed source wire before another signature.');committed+=BigInt(row.maxCostLamports);
    }
    assert(committed+maximum<=BigInt(FRESH_BONUS_BUDGET.maximumCostLamports),'Selected-source authority cost cap exceeded.');
    assert(Number.isSafeInteger(balance)&&BigInt(balance)-maximum>=BigInt(FRESH_BONUS_BUDGET.minimumAuthorityLamports),'The protected 3 SOL authority reserve would be breached.');
    const simulation=await connection.simulateTransaction(new VersionedTransaction(checked.message),{sigVerify:false,replaceRecentBlockhash:true,
      commitment:'confirmed',accounts:{encoding:'base64',addresses:[String(authority.publicKey)]}});
    const after=simulation.value?.accounts?.[0]?.lamports;
    assert(simulation.value?.err===null&&Number.isSafeInteger(after)&&after<=balance&&BigInt(balance-after)<=maximum
      &&BigInt(after)>=BigInt(FRESH_BONUS_BUDGET.minimumAuthorityLamports),'Unsigned reward simulation exceeds its reviewed costs or reserve.');
    // The production getter may return either a remote handle or a mounted
    // local Keypair. Read its secret only after every scope and cost check.
    let signature;
    if(typeof authority.remoteSign==='function')signature=await authority.remoteSign(bytes,version);
    else{const secret=authority.secretKey;assert(secret?.length===64,'The existing authority signer is unavailable.');signature=nacl.sign.detached(bytes,secret);}
    authorized.set(digest(bytes),{maxCostLamports:String(maximum),rentLamports:String(rent),feeLamports:String(fee.value),instructions:checked.kinds});
    return signature;
  }},validateAttempt:(key,row)=>validateFreshQaBonusAttempt(key,row,{authority:authority.publicKey,programId,context,snapshot,manifest}),authorizeWire:wire=>{
    const tx=VersionedTransaction.deserialize(wire),record=authorized.get(digest(tx.message.serialize()));
    assert(record,'Broadcast message was not authorized by the bounded reviewed signer.');return record;
  }};
}

export async function withFreshQaBonusRun({rewardStore,context,hash},work){
  const owner=randomUUID();
  await rewardStore.transaction(ledger=>{freshQaBonusMap(ledger,'freshQaBonusTransactions');freshQaBonusMap(ledger,'freshQaBonusRuns',{create:true});
    freshQaBonusAttempts(ledger,context,hash);
    const prior=ledger.freshQaBonusRuns[context.source];
    if(Object.hasOwn(ledger.freshQaBonusRuns,context.source))assert(plain(prior)&&typeof prior.owner==='string'&&prior.hash===hash&&prior.day===context.day&&prior.mint===context.mint
      &&['running','released'].includes(prior.status),'Malformed or conflicting saved bonus run.');
    assert(ledger.freshQaBonusRuns[context.source]?.status!=='running','Another helper owns this source; reconcile a crashed owner before retry.');
    ledger.freshQaBonusRuns[context.source]={owner,status:'running',hash,day:context.day,mint:context.mint,startedAt:new Date().toISOString()};});
  try{return await work();}finally{
    await rewardStore.transaction(ledger=>{const run=freshQaBonusMap(ledger,'freshQaBonusRuns')[context.source];assert.equal(run?.owner,owner);
      run.status='released';run.finishedAt=new Date().toISOString();});
  }
}
