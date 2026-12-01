import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram,Transaction,TransactionInstruction,TransactionMessage,VersionedMessage,ComputeBudgetProgram,AddressLookupTableAccount} from '@solana/web3.js';
import bs58 from 'bs58';

const inspect=async(a,b)=>(await import('../../launch-wallet-message.js')).inspectLaunchWalletMessage(a,b);
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const payer=key(111),recipient=key(112),hash=String(key(113));
const transfer=(amount=1,to=recipient)=>SystemProgram.transfer({fromPubkey:payer,toPubkey:to,lamports:amount});
const limit=units=>ComputeBudgetProgram.setComputeUnitLimit({units});
const price=microLamports=>ComputeBudgetProgram.setComputeUnitPrice({microLamports});
function message(v0,instructions=[transfer()],options={}){
  const args={payerKey:options.payer||payer,recentBlockhash:options.hash||hash,instructions};
  return v0?new TransactionMessage(args).compileToV0Message(options.tables||[]).serialize()
    :new Transaction({feePayer:args.payerKey,recentBlockhash:args.recentBlockhash}).add(...instructions).serializeMessage();
}
function mutate(raw,change){const m=VersionedMessage.deserialize(raw);change(m);return m.serialize();}
for(const v0 of [false,true]){
  const label=v0?'v0':'legacy';
  test(`${label}: exact messages including original compute budgets stay accepted`,async()=>{
    for(const ixs of [[transfer()],[limit(250000),price(9000),transfer()],[price(18446744073709551615n),transfer()]]){
      const raw=message(v0,ixs),result=await inspect(raw,raw);
      assert.equal(result.ok,true);assert.equal(result.priorityFeeLamports,0);
      assert.equal(result.maxPriorityFeeLamports,5000000);
    }
  });
  test(`${label}: only bounded prefix compute limit and price are accepted`,async()=>{
    for(const [prefix,fee] of [[[limit(1)],0],[[limit(1400000)],0],[[price(1000n)],1400],
      [[limit(3),price(1n)],1],[[price(1000n),limit(500000)],500],[[limit(1000000),price(5000000n)],5000000]]){
      const result=await inspect(message(v0),message(v0,[...prefix,transfer()]));
      assert.equal(result.ok,true);assert.equal(result.priorityFeeLamports,fee);
    }
  });
  const badPrefixes=[['zero limit',[limit(0)]],['excess limit',[limit(1400001)]],['duplicate limit',[limit(1),limit(2)]],
    ['duplicate price',[price(1),price(2)]],['overcap',[limit(1000000),price(5000001n)]],
    ['u64 overflow fee',[price(18446744073709551615n)]],
    ['unknown type',[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.from([1,0,0,0,0])})]],
    ['compute accounts',[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[{pubkey:payer,isSigner:true,isWritable:true}],data:limit(1).data})]],
    ['short limit',[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.from([2,1])})]],
    ['long price',[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.concat([price(1).data,Buffer.from([0])])})]],
    ['too many',[limit(1),price(1),price(2)]]];
  for(const [name,prefix] of badPrefixes)test(`${label}: rejects ${name}`,async()=>{
    assert.equal((await inspect(message(v0),message(v0,[...prefix,transfer()]))).ok,false);
  });
  test(`${label}: rejects original budget override, suffix addition, business changes and signer changes`,async()=>{
    for(const [before,after] of [
      [message(v0,[limit(200000),transfer()]),message(v0,[limit(300000),transfer()])],
      [message(v0),message(v0,[transfer(),limit(200000)])],
      [message(v0),message(v0,[limit(200000),transfer(2)])],
      [message(v0),message(v0,[limit(200000),transfer(1,key(114))])],
      [message(v0),message(v0,[limit(200000),transfer()],{hash:String(key(115))})],
      [message(v0),message(v0,[limit(200000),transfer()],{payer:recipient})],
      [message(v0),message(!v0,[limit(200000),transfer()])],
    ])assert.equal((await inspect(before,after)).ok,false);
  });
  test(`${label}: permits only bounded price prefix with the exact reviewed compute limit`,async()=>{
    for(const units of [1,1000000,1400000]){
      const original=message(v0,[limit(units),transfer()]);
      const approved=message(v0,[price(1000),limit(units),transfer()]);
      const checked=await inspect(original,approved);
      assert.equal(checked.ok,true);assert.equal(checked.priorityFeeLamports,Math.ceil(units/1000));
      for(const changed of [[limit(units),limit(units),transfer()],[price(5000000000001n),limit(units),transfer()],
        [price(1000),limit(units+1),transfer()],[price(1000),limit(units),transfer(2)]])
        assert.equal((await inspect(original,message(v0,changed))).ok,false);
    }
    for(const original of [[limit(0),transfer()],[limit(1400001),transfer()],[price(1000),transfer()],[limit(1),price(1),transfer()]])
      assert.equal((await inspect(message(v0,original),message(v0,[price(1000),...original]))).ok,false);
  });
  test(`${label}: rejects extra unused keys, reordered keys and changed privileges`,async()=>{
    const original=message(v0),approved=message(v0,[limit(200000),transfer()]);
    for(const change of [m=>{const keys=m.staticAccountKeys||m.accountKeys;keys.push(key(116));m.header.numReadonlyUnsignedAccounts++;},
      m=>{const keys=m.staticAccountKeys||m.accountKeys;[keys[1],keys[2]]=[keys[2],keys[1]];},
      m=>{m.header.numReadonlyUnsignedAccounts--;},m=>{m.header.numRequiredSignatures++;}]){
      assert.equal((await inspect(original,mutate(approved,change))).ok,false);
    }
  });
  test(`${label}: preserves an existing readonly ComputeBudget business reference`,async()=>{
    const business=new TransactionInstruction({programId:SystemProgram.programId,
      keys:[{pubkey:ComputeBudgetProgram.programId,isSigner:false,isWritable:false}],data:Buffer.from([1,2])});
    const original=message(v0,[business]),originalKeys=VersionedMessage.deserialize(original);
    // v0 compilation otherwise moves the newly invoked existing program key.
    // The accepted fixture must retain the original static-key order exactly.
    const returned=mutate(message(v0,[limit(200000),business]),m=>{
      const before=m.staticAccountKeys||m.accountKeys,after=originalKeys.staticAccountKeys||originalKeys.accountKeys;
      const remap=index=>after.findIndex(key=>key.equals(before[index]));
      for(const ix of m.version==='legacy'?m.instructions:m.compiledInstructions){
        ix.programIdIndex=remap(ix.programIdIndex);
        if(ix.accountKeyIndexes)ix.accountKeyIndexes=ix.accountKeyIndexes.map(remap);
        else ix.accounts=ix.accounts.map(remap);
      }
      if(m.version==='legacy')m.accountKeys=after;else m.staticAccountKeys=after;
    });
    assert.equal((await inspect(original,returned)).ok,true);
    const writable=new TransactionInstruction({...business,keys:[{pubkey:ComputeBudgetProgram.programId,isSigner:false,isWritable:true}]});
    assert.equal((await inspect(message(v0,[writable]),message(v0,[limit(200000),writable]))).ok,false);
  });
}
test('v0 exact lookup structure and loaded business account identities are mandatory',async()=>{
  const table=new AddressLookupTableAccount({key:key(117),state:{deactivationSlot:18446744073709551615n,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,authority:payer,addresses:[recipient,key(118)]}});
  const a=message(true,[transfer()],{tables:[table]}),b=message(true,[limit(200000),price(1000),transfer()],{tables:[table]});
  assert.equal((await inspect(a,b)).ok,true);
  for(const change of [m=>{m.addressTableLookups[0].writableIndexes[0]=1;},
    m=>{m.addressTableLookups[0].accountKey=key(119);},
    m=>{const ix=m.compiledInstructions.at(-1);ix.accountKeyIndexes[1]=0;}]){
    assert.equal((await inspect(a,mutate(b,change))).ok,false);
  }
});
test('malformed messages and trailing data fail closed without disclosing message bytes',async()=>{
  const good=message(true);
  for(const raw of [new Uint8Array(),new Uint8Array([255]),Uint8Array.from([...good,1])]){
    const result=await inspect(good,raw);assert.equal(result.ok,false);
    for(const value of [String(payer),String(recipient),hash,bs58.encode(good)])assert.equal(JSON.stringify(result).includes(value),false);
  }
});
