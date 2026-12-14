import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {communityLeaf} from '../community-merkle.js';
import {communityAddresses} from '../server/community-claim-chain.mjs';
import {createCommunityClaimService} from '../server/community-claim-service.mjs';
import {createCommunityAutoDelivery} from '../server/community-auto-delivery.mjs';
import {createWorkerLifecycle} from '../server/worker-lifecycle.mjs';

const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const program=key(1),authority=key(2),mint=key(3),recipient=key(4),eligibility=key(5);
  const {drop}=communityAddresses({programId:program,authority,mint});
  const leaf={recipient:String(recipient),amount:'100',index:0,proof:[]};
  const manifest={drop:String(drop),root:communityLeaf({drop:String(drop),...leaf}).toString('hex'),snapshotHash:'b'.repeat(64),
    expiresAt:Math.floor(Date.now()/1000)+300,leaves:[leaf]};
  const record={mint:String(mint),programId:String(program),authority:String(authority),eligibilityMint:String(eligibility),
    tokenProgram:String(TOKEN_PROGRAM_ID),snapshotBasis:'pump-migration',automaticDeliveryVersion:2,
    openingSignature:'opening',snapshot:{slot:10},manifest};
  const reads={program:0,reserve:0,payment:0};let programEvidence=async()=>({account:{executable:true},sha256:'a'.repeat(64)});
  let reserve={verified:true,status:'drop-active',merkleRoot:manifest.root,snapshotHash:manifest.snapshotHash,migrationSlot:10,expiresAt:manifest.expiresAt};
  let paid=null;
  const connection={getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getMultipleAccountsInfoAndContext:async(addresses,options)=>{
      assert.deepEqual(options,{commitment:'finalized'});reads.payment++;
      const {payment}=communityAddresses({programId:program,authority,mint,recipient});
      return{context:{slot:10},value:addresses.map(address=>address.equals(payment)?paid:null)};
    },
    getAccountInfo:async(_address,commitment)=>{assert.equal(commitment,'finalized');reads.payment++;return paid;}};
  const service=createCommunityClaimService({connection,programId:program,authority,eligibilityMint:eligibility,
    expectedCommunityProgramDataSha256:'a'.repeat(64),snapshotArchive:null,
    store:{read:async()=>({communityDrops:{[String(mint)]:record}}),transaction:async()=>assert.fail('Proof cannot write')},
    programEvidence:async()=>{reads.program++;return programEvidence();},
    reserveReader:async({connection:reader})=>{reads.reserve++;return typeof reserve==='function'?reserve(reader):reserve;}});
  return{reads,record,leaf,program,authority,connection,service,
    run:(forAutomaticDelivery=true)=>service.recipientProof({mint:String(mint),wallet:String(recipient),allowRecentProgramProof:false,forAutomaticDelivery}),
    programEvidence:fn=>{programEvidence=fn;},reserve:value=>{reserve=value;},paid:value=>{paid=value;},
    validPayment:()=>{const data=Buffer.alloc(92);createHash('sha256').update('account:CommunityPayment').digest().copy(data,0,0,8);
      drop.toBuffer().copy(data,8);recipient.toBuffer().copy(data,40);data.writeBigUInt64LE(100n,72);return{owner:program,data};}};
}

test('fresh reserve and payment reads start while fresh program verification is pending',async()=>{
  const f=fixture();let release;const gate=new Promise(resolve=>{release=resolve;});
  f.programEvidence(async()=>{await gate;return{account:{executable:true},sha256:'a'.repeat(64)};});
  const pending=f.run();await turn();const early={...f.reads};release();
  assert.equal((await pending).status,'claimable');
  assert.deepEqual(early,{program:1,reserve:1,payment:1});
});

test('positive payment cannot bypass rejected current program or reserve evidence',async()=>{
  const badProgram=fixture();badProgram.paid(badProgram.validPayment());
  badProgram.programEvidence(async()=>({account:{executable:true},sha256:'c'.repeat(64)}));
  await assert.rejects(badProgram.run(),/differs from the reviewed build/);
  const badReserve=fixture();badReserve.paid(badReserve.validPayment());badReserve.reserve({verified:false});
  assert.equal((await badReserve.run()).status,'unavailable');
});

test('a positive payment waits for pending fresh reserve validation before being claimed',async()=>{
  const f=fixture();f.paid(f.validPayment());let release,settled=false;
  const gate=new Promise(resolve=>{release=resolve;});
  // A reserve promise is returned by the injected reader and must be awaited.
  f.reserve(gate);const pending=f.run().then(result=>{settled=true;return result;});
  await turn();assert.equal(settled,false);assert.equal(f.reads.payment,1);
  release({verified:false});assert.equal((await pending).status,'unavailable');
});

for(const automatic of [true,false]){
  test(`community ${automatic?'saved-attempt':'HTTP'} proof drains reserve work after program verification fails`,async()=>{
    const f=fixture(),reserve=Promise.withResolvers();
    f.reserve(reserve.promise);
    f.programEvidence(async()=>{throw new Error('Program read unavailable');});
    const worker=createWorkerLifecycle({name:'community-proof-test'});
    const proof=worker.run(()=>f.run(automatic).catch(error=>error.message));
    await turn();
    assert.equal(f.reads.reserve,1);
    worker.stop();
    let drained=false;
    const drain=worker.drain().then(()=>{drained=true;});
    await turn();
    try{assert.equal(drained,false);}
    finally{reserve.resolve({verified:false});}
    assert.equal(await proof,'Program read unavailable');
    await drain;
  });

  test(`community ${automatic?'saved-attempt':'HTTP'} proof drains raw RPCs after its reserve verifier fails fast`,async()=>{
    const f=fixture(),slot=Promise.withResolvers();
    f.connection.getSlot=()=>slot.promise;
    f.connection.getBlockHeight=async()=>{throw new Error('Reserve reference unavailable');};
    f.reserve(reader=>Promise.all([reader.getSlot(),reader.getBlockHeight()]));
    const worker=createWorkerLifecycle({name:'community-proof-rpc-test'});
    const proof=worker.run(()=>f.run(automatic).catch(error=>error.message));
    await turn();
    assert.equal(f.reads.reserve,1);
    worker.stop();
    let drained=false;
    const drain=worker.drain().then(()=>{drained=true;});
    await turn();
    try{assert.equal(drained,false);}
    finally{slot.resolve(10);}
    assert.equal(await proof,'Reserve reference unavailable');
    await drain;
  });
}

test('fresh parallel reads still reject corrupt payments and do not cache mutable proof inputs',async()=>{
  const f=fixture();f.paid(f.validPayment());assert.equal((await f.run()).status,'claimed');
  f.paid(null);assert.equal((await f.run()).status,'claimable');
  assert.deepEqual(f.reads,{program:2,reserve:2,payment:2});
  const invalid=f.validPayment();invalid.data.writeBigUInt64LE(99n,72);f.paid(invalid);
  await assert.rejects(f.run(),/payment account conflicts/);
});

test('corrupt local manifest leaf rejects before fresh proof RPCs',async()=>{
  const f=fixture();f.leaf.amount='99';await assert.rejects(f.run(),/local verification/);
  assert.deepEqual(f.reads,{program:0,reserve:0,payment:0});
});

test('blockhash and exact rent reads start together before building the claim transaction',async()=>{
  const f=fixture();let release;const gate=new Promise(resolve=>{release=resolve;});const rents=[];
  f.connection.getLatestBlockhash=async commitment=>{assert.equal(commitment,'finalized');await gate;return{blockhash:String(key(6)),lastValidBlockHeight:100};};
  f.connection.getMinimumBalanceForRentExemption=async(size,commitment)=>{assert.equal(commitment,'finalized');rents.push(size);return size;};
  const delivery=createCommunityAutoDelivery({connection:f.connection,store:{},service:{recipientProof:async()=>({status:'claimable'})},
    authority:{publicKey:f.authority},programId:String(f.program),approvedHash:'a'.repeat(64),execute:async args=>args.prepare()});
  const pending=delivery.pay(f.record,f.leaf);await turn();const early=[...rents];release();
  const built=await pending;assert.deepEqual(early,[512,92]);assert.equal(built.estimatedRentLamports,'604');
  assert.equal(built.lastValidBlockHeight,100);assert.equal(built.transaction.message.compiledInstructions.length,2);
});
