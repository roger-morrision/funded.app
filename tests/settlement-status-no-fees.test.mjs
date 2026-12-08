import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';
import { SOLANA_GENESIS } from '../solana-network.js';
import { verifyRecordedV3Settlements } from '../server/v3-settlement-status.mjs';
import { createSettlementStatusReader } from '../server/settlement-status-reader.mjs';

const address = byte => new PublicKey(Buffer.alloc(32, byte)).toBase58();
const programId = address(1), mint = address(2), router = address(3);
const authority = new PublicKey(address(4)), approvedHash = 'a'.repeat(64);
const signature = '2'.repeat(88), emptySignature = '3'.repeat(88);
const claimId = 'b'.repeat(64), settlementSignature = '4'.repeat(88);
function fixture() {
  const collection = { scope:'per-mint-v3', cluster:'devnet', mint, router, programId,
    signature, status:'collected', collectedLamports:100,
    onchainVerified:true, attribution:'mint-verified', claimId };
  const noFees = { scope:'per-mint-v3', cluster:'devnet', mint, router, programId,
    signature:emptySignature, status:'no-fees', collectedLamports:0,
    onchainVerified:false, attribution:'unverified', slot:15 };
  const state = { collections:{[signature]:collection,[emptySignature]:noFees},
    launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creatorWallet:address(5),
      pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,router,
        initialAuthority:authority.toBase58(),protocolSplit:{}}}},
    v3Settlements:{[signature]:{status:'finalized',cluster:'devnet',mint,claimId,
      collectionSignature:signature,expectedLamports:'100',settlementSignature,
      categoryLamports:['100'],authorization:'creator'}} };
  const options = { state, programId, approvedHash,
    connection:{getGenesisHash:async()=>SOLANA_GENESIS.devnet},
    readProgram:async()=>({account:{executable:true},sha256:approvedHash}),
    verifyGlobal:async()=>({verified:true,authority}),
    loadCollection:async({signature:requested})=>requested===signature ? {
      signature,claimId:Buffer.from(claimId,'hex'),expectedLamports:100n,router } : null,
    loadSettlement:async()=>({signature:settlementSignature,claimId,expectedLamports:'100',
      router,cluster:'devnet',categoryLamports:['100'],authorization:'creator'}) };
  return {state,options,noFees,collection};
}

test('settlement audit excludes terminal zero-fee attempts from funded collection proofs',async()=>{
  const {options}=fixture();
  assert.deepEqual(await verifyRecordedV3Settlements(options),{
    verified:true,scope:'all-recorded-v3-collections',recorded:1,checked:1 });
});

test('an inventory containing only zero-fee attempts cannot claim verified settlements',async()=>{
  const {state,options}=fixture(); delete state.collections[signature];
  const proof=await verifyRecordedV3Settlements(options);
  assert.equal(proof.verified,false); assert.equal(proof.recorded,0);
  assert.equal(proof.reason,'no-v3-collections');
});

test('pending, nonzero, malformed and contradictory zero-fee records remain audit failures',async()=>{
  const mutations = [
    row=>{row.status='verification-pending';}, row=>{row.status='collected';},
    row=>{row.collectedLamports=1;}, row=>{row.collectedLamports='0';},
    row=>{delete row.collectedLamports;}, row=>{row.collectedLamports=-1;},
    row=>{row.collectedLamports=NaN;}, row=>{row.collectedLamports=null;},
    row=>{row.onchainVerified=true;}, row=>{delete row.onchainVerified;},
    row=>{row.attribution='mint-verified';}, row=>{delete row.attribution;},
    row=>{row.claimId=claimId;}, row=>{row.claimId='';},
    row=>{row.slot=0;}, row=>{delete row.slot;}, row=>{row.slot=1.5;},
    row=>{row.signature='invalid';}, row=>{row.mint='invalid';},
    row=>{row.router='invalid';}, row=>{row.programId='invalid';},
    row=>{row.genesisHash=SOLANA_GENESIS['mainnet-beta'];},
    (row,state)=>{delete state.launches[row.mint];},
    (row,state)=>{state.launches[row.mint].onchainVerified=false;},
    (row,state)=>{state.launches[row.mint].pumpFeeRoute.router=address(6);},
    (row,state)=>{state.collections.wrongKey=row;delete state.collections[emptySignature];},
    (row,state)=>{state.v3Settlements[row.signature]={status:'pending'};},
    (row,state)=>{state.v3Settlements[row.signature]=null;},
  ];
  for(const mutate of mutations){
    const {noFees,state,options}=fixture(); mutate(noFees,state);
    const proof=await verifyRecordedV3Settlements(options);
    assert.equal(proof.verified,false,mutate.toString());
    assert.equal(proof.recorded,2,mutate.toString());
    assert.ok(proof.failures.some(row=>row.collectionSignature===noFees.signature),mutate.toString());
    assert.equal(proof.reason,'record-mismatch-or-pending');
  }
});

test('funded collection settlement proofs remain mandatory beside zero-fee attempts',async()=>{
  const {state,options}=fixture(); delete state.v3Settlements[signature];
  const proof=await verifyRecordedV3Settlements(options);
  assert.equal(proof.verified,false); assert.equal(proof.recorded,1);
  assert.equal(proof.reason,'record-mismatch-or-pending');
});

test('a finalized stored settlement still requires both live collection and settlement proofs',async()=>{
  for(const [missing,reason] of [['loadCollection','collection-proof-unavailable'],
    ['loadSettlement','settlement-proof-unavailable']]){
    const {options}=fixture(); options[missing]=async()=>null;
    const proof=await verifyRecordedV3Settlements(options);
    assert.equal(proof.verified,false); assert.equal(proof.recorded,1);
    assert.equal(proof.reason,reason);
  }
});

test('status reader uses the same funded inventory and invalidates it when a zero-fee record becomes pending',async()=>{
  const {state,options,noFees}=fixture();
  const read = createSettlementStatusReader({
    readSnapshot:async()=>({identity:{cluster:'devnet'},state}),
    verify:({state:snapshot})=>verifyRecordedV3Settlements({...options,state:snapshot}),
  });
  const initial=await read();
  assert.equal(initial.verified,true); assert.equal(initial.recorded,1);
  assert.equal(initial.checked,1); assert.equal((await read()).cached,true);
  noFees.status='verification-pending';
  const changed=await read();
  assert.equal(changed.verified,false); assert.equal(changed.recorded,2);
  assert.equal(changed.reason,'record-mismatch-or-pending');
});

test('a newly recorded settlement for a zero-fee attempt invalidates cached funded evidence',async()=>{
  const {state,options}=fixture();
  const read=createSettlementStatusReader({readSnapshot:async()=>({identity:{cluster:'devnet'},state}),
    verify:({state:snapshot})=>verifyRecordedV3Settlements({...options,state:snapshot})});
  assert.equal((await read()).verified,true);
  state.v3Settlements[emptySignature]={status:'finalized',expectedLamports:'100'};
  const proof=await read();
  assert.equal(proof.verified,false); assert.equal(proof.recorded,2);
  assert.equal(proof.failed,1); assert.equal(proof.reason,'record-mismatch-or-pending');
});

test('status reader preserves sanitized failure arrays for conflicting zero-fee records',async()=>{
  const {state,options,noFees}=fixture(); noFees.collectedLamports=1;
  const read=createSettlementStatusReader({readSnapshot:async()=>({identity:{cluster:'devnet'},state}),
    verify:({state:snapshot})=>verifyRecordedV3Settlements({...options,state:snapshot})});
  const proof=await read();
  assert.equal(proof.verified,false); assert.equal(proof.recorded,2);
  assert.equal(proof.failed,1); assert.ok(Array.isArray(proof.failures));
  assert.deepEqual(proof.failures,[{mint,collectionSignature:emptySignature,reason:'record-mismatch-or-pending'}]);
});
