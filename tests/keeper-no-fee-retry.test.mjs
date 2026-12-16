import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createKeeperCollectionRoutes} from '../server/routes/keeper-collection.mjs';
import {deriveMintRouterV3} from '../mint-router-v3.js';
const address=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
const mint=address(1),programId=address(2),router=address(3),signature='2'.repeat(88);
function journalFixture({status='verification-pending',afterSign=()=>{},noFees=false}={}){
 const router=String(deriveMintRouterV3(programId,mint).address),alertKey='fee-collect:'+mint;
 const state={launches:{[mint]:{mint,creator:router,creatorWallet:address(8),cluster:'devnet',onchainVerified:true,
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,router,programId,initialAuthority:address(6),protocolSplit:{}}}},collections:{},alerts:{}};
 const identity={mint,router,programId,cluster:'devnet',signature,scope:'per-mint-v3'};
 const original={signedTransaction:'private-signed-original',wireHash:'b'.repeat(64),messageHash:'c'.repeat(64),blockhash:address(9),lastValidBlockHeight:75};
 const response={},handler=createKeeperCollectionRoutes({solanaCluster:'devnet',env:{FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'d'.repeat(64)},
  requireAuthorized:()=>true,body:async()=>({mint,signature}),
  store:{read:async()=>structuredClone(state),readLaunch:async()=>state.launches[mint],update:async change=>change(state)},
  collectPumpCreatorFees:async({onSigned})=>{
   await onSigned({...identity,...original,status:'verification-pending',attribution:'unverified',onchainVerified:false});
   const result={...identity,status,onchainVerified:status==='collected',...(status==='collected'?{collectedLamports:12,claimId:'a'.repeat(64)}:{})};
   afterSign({state,result,alertKey});return result;
  },connectionFactory:()=>({}),verifyV3LaunchRouterReadiness:async()=>({ready:true,configuredRouter:router}),
  loadFinalizedV3PumpCollection:async()=>noFees?null:{...identity,slot:30,expectedLamports:12n,claimId:Buffer.alloc(32,7)},
  isNoFeeCollection:async()=>noFees?{slot:30}:null,
  respond:(_res,status,data)=>Object.assign(response,{status,data})});
 const request=async(path='collect')=>{await handler({method:'POST'},{},new URL('http://local/api/keeper/'+path));return structuredClone(response);};
 return {request,state,original,alertKey};
}
test('ordinary collection preserves the signed journal through pending, success and reconciliation without returning wire bytes',async()=>{
 for(const options of [{status:'collected'},{},{noFees:true}]){
  const {request,state,original}=journalFixture(options);
  const result=await request();assert.equal(result.status,200);assert.equal(result.data.signedTransaction,undefined);
  const check=()=>{for(const [key,value] of Object.entries(original))assert.equal(state.collections[signature][key],value,key);};
  check();
  if(options.status!=='collected'){
   const recovered=await request('reconcile-v3-collection');assert.equal(recovered.status,200);
   assert.equal(recovered.data.status,options.noFees?'no-fees':'collected');assert.equal(recovered.data.signedTransaction,undefined);check();
  }
 }
});
test('ordinary collection cannot replace the journal or release another attempt after signing',async()=>{
 for(const afterSign of [
  ({result})=>result.signature='3'.repeat(88),
  ({result})=>result.signedTransaction='replacement',
  ({state,alertKey})=>state.alerts[alertKey]={mint,status:'executing',signature:'3'.repeat(88)},
 ]){
  const {request,state,original,alertKey}=journalFixture({status:'collected',afterSign});
  const result=await request();assert.equal(result.status,409);
  assert.equal(state.collections[signature].signedTransaction,original.signedTransaction);
  assert.equal(state.collections[signature].status,'verification-pending');assert.equal(state.collections['3'.repeat(88)],undefined);
  assert.notEqual(state.alerts[alertKey].status,'complete');
 }
});
test('an uncertain ordinary collection leaves the original held until reconciliation',async()=>{
 const {request,state,original,alertKey}=journalFixture({afterSign:()=>{throw Object.assign(Error('lost after signing'),{code:'V3_COLLECTION_PREFLIGHT_UNAVAILABLE',transactionSubmitted:false});}});
 await assert.rejects(request(),/lost after signing/);
 assert.equal(state.alerts[alertKey].status,'review-required');assert.equal(state.alerts[alertKey].signature,signature);
 assert.equal((await request()).status,409);assert.equal(state.collections[signature].signedTransaction,original.signedTransaction);
 const recovery=await request('reconcile-v3-collection');assert.equal(recovery.status,200);assert.equal(recovery.data.signedTransaction,undefined);
});
function fixture({alertStatus='no-fees',mutate=()=>{},paused=false}={}){
  const row={signature,mint,router,programId,scope:'per-mint-v3',cluster:'devnet',status:'no-fees',
    collectedLamports:0,onchainVerified:false,attribution:'unverified',slot:10};
  const state={collections:{[signature]:row},v3Settlements:{},alerts:{[`fee-collect:${mint}`]:{mint,status:alertStatus,signature}},
    launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creator:router,
      pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,router}}}};
  mutate(row,state);
  const responses=[];
  const handler=createKeeperCollectionRoutes({solanaCluster:'devnet',env:paused?{FUNDED_FEE_COLLECTION_PAUSED_MINTS:mint}:{},
    requireAuthorized:()=>true,body:async()=>({mint}),
    store:{read:async()=>state,readLaunch:async key=>state.launches[key],update:async change=>change(state)},
    collectPumpCreatorFees:async()=>({scope:'per-mint-v3',mint,status:'nothing-to-collect'}),
    respond:(_res,status,body)=>responses.push({status,body})});
  const request=async(method,path)=>{await handler({method},{},new URL('http://local'+path));return responses.at(-1);};
  return{state,request};
}
test('a finalized zero-fee attempt does not permanently block the next collection',async()=>{
  const {request}=fixture();
  const result=await request('POST','/api/keeper/collect');
  assert.equal(result.status,200);assert.equal(result.body.status,'nothing-to-collect');
});
test('legacy review-required alerts for terminal zero-fee attempts are retryable to both worker discovery and collection',async()=>{
  const previous=process.env.FUNDED_V3_COLLECTION_ENABLED;process.env.FUNDED_V3_COLLECTION_ENABLED='true';
  try{
    const {request}=fixture({alertStatus:'review-required'});
    const discovered=await request('GET','/api/keeper/collection-candidates');
    assert.equal(discovered.body.mints.find(row=>row.mint===mint).collectionStatus,'no-fees');
    const result=await request('POST','/api/keeper/collect');
    assert.equal(result.status,200);assert.equal(result.body.status,'nothing-to-collect');
  }finally{if(previous===undefined)delete process.env.FUNDED_V3_COLLECTION_ENABLED;else process.env.FUNDED_V3_COLLECTION_ENABLED=previous;}
});
test('ambiguous zero-fee rows and unrelated review or executing locks still block collection',async()=>{
  const mutations=[row=>{row.status='verification-pending';},row=>{row.collectedLamports=1;},
    row=>{row.collectedLamports='0';},row=>{row.claimId='a'.repeat(64);},row=>{row.slot=0;},
    row=>{row.onchainVerified=true;},(row,state)=>{state.v3Settlements[signature]={status:'pending'};},
    (row,state)=>{state.alerts[`fee-collect:${mint}`].signature='3'.repeat(88);},
    (row,state)=>{state.alerts[`fee-collect:${mint}`].status='executing';}];
  for(const mutate of mutations){
    const {request}=fixture({alertStatus:'review-required',mutate});
    assert.equal((await request('POST','/api/keeper/collect')).status,409,mutate.toString());
  }
});
test('an unlocked alert cannot hide pending, nonzero or malformed collections through the zero-fee exception',async()=>{
  for(const mutate of [row=>{row.status='verification-pending';},row=>{row.collectedLamports=1;},
    row=>{row.cluster=undefined;},row=>{row.cluster='mainnet-beta';},row=>{row.collectedLamports='0';},
    row=>{delete row.slot;},row=>{row.router='invalid';},row=>{row.attribution='mint-verified';},
    (row,state)=>{state.v3Settlements[signature]=null;}]){
    const {request}=fixture({mutate});const response=await request('POST','/api/keeper/collect');
    assert.equal(response.status,409,mutate.toString());
    assert.equal(response.body.collectionSignature,signature,mutate.toString());
  }
});
test('a terminal zero-fee attempt cannot override an operational mint pause',async()=>{
  const {request,state}=fixture({paused:true,alertStatus:'review-required'});
  const result=await request('POST','/api/keeper/collect');
  assert.equal(result.status,409);assert.equal(result.body.status,'collection-paused');
  assert.equal(state.alerts[`fee-collect:${mint}`].status,'review-required');
});
