import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {verifyRecordedV3Settlements} from '../server/v3-settlement-status.mjs';
import {createSettlementStatusReader} from '../server/settlement-status-reader.mjs';

const address=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
function fixture(count=1){
 const programId=address(1),mint=address(2),router=address(3),authority=new PublicKey(address(4)),approvedHash='a'.repeat(64);
 const state={collections:{},v3Settlements:{},launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creatorWallet:address(5),
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,router,initialAuthority:String(authority),protocolSplit:{}}}}};
 for(let index=0;index<count;index++){
  const signature=bs58.encode(Buffer.alloc(64,index+1)),settlementSignature=bs58.encode(Buffer.alloc(64,index+101)),claimId=Buffer.alloc(32,index+1).toString('hex');
  state.collections[signature]={scope:'per-mint-v3',cluster:'devnet',mint,router,programId,signature,status:'collected',
   collectedLamports:100,onchainVerified:true,attribution:'mint-verified',claimId};
  state.v3Settlements[signature]={status:'finalized',cluster:'devnet',mint,claimId,collectionSignature:signature,
   expectedLamports:'100',settlementSignature,categoryLamports:['100'],authorization:'creator'};
 }
 const calls={network:0,program:0,global:0,collection:0,settlement:0};
 const options={state,programId,approvedHash,verifiedProofCache:new Map(),connection:{getGenesisHash:async()=>{calls.network++;return SOLANA_GENESIS.devnet;}},
  readProgram:async()=>{calls.program++;return{account:{executable:true},sha256:options.approvedHash};},
  verifyGlobal:async()=>{calls.global++;return{verified:true,authority:new PublicKey(state.launches[mint].pumpFeeRoute.initialAuthority)};},
  loadCollection:async({signature})=>{calls.collection++;const row=state.collections[signature];return{signature,claimId:Buffer.from(row.claimId,'hex'),expectedLamports:BigInt(row.collectedLamports),router:row.router};},
  loadSettlement:async({signature,claimId,expectedLamports})=>{calls.settlement++;assert(Buffer.isBuffer(claimId));assert.equal(typeof expectedLamports,'bigint');
   const row=Object.values(state.v3Settlements).find(row=>row.settlementSignature===signature);return{...row,signature,router};}};
 return{options,state,calls,mint,authority,router};
}
const abort=()=>{throw new DOMException('The scan was aborted','AbortError');};
const warmSource=async f=>{const settle=f.options.loadSettlement;f.options.loadSettlement=abort;
 const result=await verifyRecordedV3Settlements(f.options);assert.equal(result.verified,false);f.options.loadSettlement=settle;return result;};

test('35 completed collection proofs survive aborted settlements, then every settlement is independently verified',async()=>{
 const f=fixture(35);await warmSource(f);
 assert.equal(f.calls.collection,35);assert.equal(f.options.verifiedProofCache.size,35);
 const proof=await verifyRecordedV3Settlements(f.options);
 assert.deepEqual(proof,{verified:true,scope:'all-recorded-v3-collections',recorded:35,checked:35});
 assert.equal(f.calls.collection,35,'second pass must reuse only complete collection checkpoints');assert.equal(f.calls.settlement,35);
 assert.equal(f.calls.network,2);assert.equal(f.calls.program,2);assert.equal(f.calls.global,2);
 assert.equal(f.options.verifiedProofCache.size,35,'completed pairs replace their source checkpoints');
 assert.deepEqual(await verifyRecordedV3Settlements(f.options),proof);
 assert.equal(f.calls.collection,35);assert.equal(f.calls.settlement,35);assert.equal(f.calls.program,3);assert.equal(f.calls.global,3);
});

test('the real status-reader abort retains only a source checkpoint until a later fully proved scan',async()=>{
 const f=fixture();let block=true,observedAbort;
 const aborted=new Promise(resolve=>{observedAbort=resolve;});
 const read=createSettlementStatusReader({responseWaitMs:1,verificationTimeoutMs:15,maxAgeMs:1,
  readSnapshot:async()=>({identity:{cluster:'devnet'},state:f.state}),
  verify:({state,signal})=>verifyRecordedV3Settlements({...f.options,state,
   loadSettlement:args=>block?new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{observedAbort();reject(new DOMException('Scan timed out','AbortError'));},{once:true})):f.options.loadSettlement(args)})});
 assert.equal((await read()).verified,false);await aborted;
 assert.equal(f.calls.collection,1);assert.equal(f.options.verifiedProofCache.size,1);
 await new Promise(resolve=>setTimeout(resolve,5));block=false;
 const completed=await read();assert.equal(completed.verified,true);assert.equal(completed.checked,1);
 assert.equal(f.calls.collection,1);assert.equal(f.calls.settlement,1);
});

test('checkpoint expiry and future clocks require fresh source proof and cannot extend the complete-pair lifetime',async()=>{
 for(const age of [300000,300001,-1000]){
  const f=fixture();await warmSource(f);
  for(const [key,value]of f.options.verifiedProofCache)f.options.verifiedProofCache.set(key,{...value,checkedAt:Date.now()-age});
  assert.equal((await verifyRecordedV3Settlements(f.options)).verified,true);assert.equal(f.calls.collection,2);
 }
 const f=fixture();await warmSource(f);const oldest=Date.now()-200000;
 for(const [key,value]of f.options.verifiedProofCache)f.options.verifiedProofCache.set(key,{...value,checkedAt:oldest});
 assert.equal((await verifyRecordedV3Settlements(f.options)).verified,true);
 assert.equal(f.calls.collection,1);assert.deepEqual([...f.options.verifiedProofCache.values()],[oldest]);
});

test('every stored input, deployment, authority and network boundary still gates a checkpoint hit',async()=>{
 for(const change of [
  f=>{Object.values(f.state.collections)[0].reviewNote='changed';},
  f=>{Object.values(f.state.v3Settlements)[0].reviewNote='changed';},
  f=>{f.state.launches[f.mint].name='Changed launch';},
  f=>{f.options.approvedHash='b'.repeat(64);},f=>{f.options.programId=address(9);f.state.launches[f.mint].pumpFeeRoute.programId=address(9);Object.values(f.state.collections)[0].programId=address(9);},
  f=>{f.state.launches[f.mint].pumpFeeRoute.initialAuthority=address(8);},
 ]){
  const f=fixture();await warmSource(f);change(f);await verifyRecordedV3Settlements(f.options);
  assert.equal(f.calls.collection,2,'mutated identity must not reuse a checkpoint: '+change.toString());
 }
 for(const boundary of ['network','program','global','cluster']){
  const f=fixture();await warmSource(f);
  if(boundary==='network')f.options.connection.getGenesisHash=async()=>SOLANA_GENESIS['mainnet-beta'];
  if(boundary==='program')f.options.readProgram=async()=>({account:{executable:true},sha256:'c'.repeat(64)});
  if(boundary==='global')f.options.verifyGlobal=async()=>({verified:false,authority:f.authority});
  if(boundary==='cluster'){
   f.options.cluster='mainnet-beta';f.state.launches[f.mint].cluster='mainnet-beta';
   for(const row of [...Object.values(f.state.collections),...Object.values(f.state.v3Settlements)])row.cluster='mainnet-beta';
   f.options.connection.getGenesisHash=async()=>SOLANA_GENESIS['mainnet-beta'];
  }
  assert.equal((await verifyRecordedV3Settlements(f.options)).verified,false);assert.equal(f.calls.settlement,0);
 }
});

test('invalid or interrupted collection proofs never become checkpoints or a verified status',async()=>{
 for(const invalid of [null,{signature:'wrong'},'throw', 'amount','router','claim']){
  const f=fixture(),load=f.options.loadCollection;
  f.options.loadCollection=async args=>{if(invalid==='throw')return abort();const proof=await load(args);
   if(invalid==='amount')return{...proof,expectedLamports:101n};if(invalid==='router')return{...proof,router:address(9)};
   if(invalid==='claim')return{...proof,claimId:Buffer.alloc(32,99)};return invalid;};
  const result=await verifyRecordedV3Settlements(f.options);assert.equal(result.verified,false);
  assert.equal(f.options.verifiedProofCache.size,0);assert.equal(f.calls.settlement,0);
 }
});

test('source-only checkpoints cannot bypass settlement fields, authorization or the shared 100-entry limit',async()=>{
 for(const mutation of ['missing','authorization','categories']){
  const f=fixture();await warmSource(f);const load=f.options.loadSettlement;
  f.options.loadSettlement=async args=>{const proof=await load(args);return mutation==='missing'?null:mutation==='authorization'?{...proof,authorization:'wrong'}:{...proof,categoryLamports:['99']};};
  assert.equal((await verifyRecordedV3Settlements(f.options)).verified,false);assert.equal(f.calls.collection,1);
  assert([...f.options.verifiedProofCache.values()].every(value=>typeof value==='object'));
 }
 const f=fixture(100);await warmSource(f);assert.equal(f.options.verifiedProofCache.size,100);
 assert.equal((await verifyRecordedV3Settlements(f.options)).verified,true);assert.equal(f.options.verifiedProofCache.size,100);assert.equal(f.calls.collection,100);
});
