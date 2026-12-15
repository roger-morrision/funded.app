import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction,AddressLookupTableAccount,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,NATIVE_MINT,ASSOCIATED_TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
import bs58 from 'bs58';
import {v3BuybackNextOrder,v3BuybackSourceSpent} from '../../server/v3-buyback-orders.mjs';
import {queueV3BuybackCycle} from '../../server/v3-buyback-cycle.mjs';
import {aggregateBuybackSource,activeAggregateOrder,aggregatePendingBuybacks} from '../../server/v3-buyback-aggregate.mjs';
import {v3BuybackId,buildV3BuybackInstruction} from '../../server/v3-buyback-instruction.mjs';
import {createV3BuybackRoutes} from '../../server/routes/v3-buyback.mjs';
import {v3AllocationPlan} from '../../server/v3-allocation-plan.mjs';
import {v3BuybackFeeSetup} from '../../server/v3-buyback-setup.mjs';
import {priceConfigAddress} from '../../server/buyback-price-signer.mjs';
import {V3_DEVNET_FUNDED_MINT,V3_DEVNET_FUNDED_POOL} from '../../server/buyback-assets.mjs';
import {deriveMintVaultsV3} from '../../mint-router-v3.js';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {buildFeeDistributionPolicy} from '../../distribution-policy.js';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {v3BuybackPendingStatus,shouldAttemptV3Buyback} from '../../server/v3-buyback-worker-policy.mjs';
import {attemptV3Buyback} from '../../server/v3-buyback-attempts.mjs';
import {remainingBuybackDailyBudget} from '../../server/v3-buyback-execution-policy.mjs';
import {createRewardStatusRoutes} from '../../server/routes/reward-status.mjs';

const pair=n=>Keypair.fromSeed(Buffer.alloc(32,n)),key=n=>pair(n).publicKey;
const mint=String(key(9)),programId=String(key(8)),source=bs58.encode(Buffer.alloc(64,7)),otherSource=bs58.encode(Buffer.alloc(64,6));

// Local signed bytes are retention fixtures, not genuine native buyback proof.
function original(overrides={}) {
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:key(1),recentBlockhash:String(key(4)),instructions:[
  new TransactionInstruction({programId:new PublicKey(programId),keys:[{pubkey:key(2),isSigner:true,isWritable:false}],
   data:Buffer.from('synthetic-platform-original-retention')})]}).compileToV0Message());tx.sign([pair(1),pair(2)]);
 return {mint,collectionSignature:source,programId,approvedHash:'a'.repeat(64),round:1,cycleId:'retained-cycle',
  buybackId:v3BuybackId([source]).toString('hex'),status:'finalized',finalized:true,vaultDebitVerified:true,burnInstructionVerified:true,
  signature:bs58.encode(tx.signatures[0]),signedTransaction:Buffer.from(tx.serialize()).toString('base64'),
  blockhash:tx.message.recentBlockhash,lastValidBlockHeight:100,spentLamports:'4000',maxTotalDebit:'10000',
  baseTokenProgram:String(TOKEN_PROGRAM_ID),spendableQuoteIn:'10000',minBaseAmountOut:'10',
  pumpProgram:programId,pumpData:Buffer.from('synthetic retained pump descriptor').toString('base64'),pumpKeys:[],...overrides};
}

test('platform buyback retains a label-only finalized original across restart until all native proof flags exist',()=>{
 for(const field of ['finalized','vaultDebitVerified','burnInstructionVerified']) {
  const row=original();delete row[field];const state=JSON.parse(JSON.stringify({v3BuybackOrders:{[source]:row}})),before=structuredClone(state);
  assert.equal(v3BuybackSourceSpent(state,source,programId),0n);
  const next=v3BuybackNextOrder(state,source);
  assert.equal(next.key,source);assert.equal(next.round,1);assert.deepEqual(next.row,row);
  assert.deepEqual(state,before,'Observation must preserve the original signed bytes and identity.');
 }
});

test('platform cycle cannot queue a successor round over an unverified finalized original',()=>{
 const row=original({burnInstructionVerified:false}),state={v3BuybackOrders:{[source]:row},
  launches:{[mint]:{onchainVerified:true,pumpFeeRoute:{programId}}},
  collections:{[source]:{signature:source,onchainVerified:true,programId}},
  v3Settlements:{[source]:{status:'finalized',mint,collectionSignature:source,allocationPlan:{status:'allocated-not-funded',protocol:{buybackLamports:'10000'}}}}};
 const before=structuredClone(state.v3BuybackOrders);
 queueV3BuybackCycle(state,{dashboard:{},programId,hash:'a'.repeat(64),cycleId:'new-cycle'});
 assert.deepEqual(state.v3BuybackOrders,before);
});

test('a fully verified platform burn permits only its next round and the exact remaining source allocation',()=>{
 const state={v3BuybackOrders:{[source]:original()},launches:{[mint]:{onchainVerified:true,pumpFeeRoute:{programId}}},
  collections:{[source]:{signature:source,onchainVerified:true,programId}},
  v3Settlements:{[source]:{status:'finalized',mint,collectionSignature:source,allocationPlan:{status:'allocated-not-funded',protocol:{buybackLamports:'10000'}}}}};
 assert.equal(v3BuybackSourceSpent(state,source,programId),4000n);
 assert.equal(v3BuybackNextOrder(state,source).round,2);
 queueV3BuybackCycle(state,{dashboard:{},programId,hash:'a'.repeat(64),cycleId:'new-cycle'});
 const queued=state.v3BuybackOrders[source+':2'];assert.equal(queued.maxTotalDebit,'6000');assert.equal(queued.round,2);
 assert.equal(queued.collectionSignature,source);assert.equal(state.v3BuybackOrders[source].signature,original().signature);
});

function routeFixture() {
 const authority=pair(1),price=pair(2),creator=String(key(3)),router=String(key(5));
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:creator,pumpFeeRoute:{scope:'per-mint-v3',programId,
  initialAuthority:String(authority.publicKey),router,protocolSplit:PROTOCOL_FEE_SPLIT},
  feeDistribution:buildFeeDistributionPolicy({creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0,xRecipient:''})};
 const state={launches:{[mint]:launch},collections:{},v3Settlements:{},v3BuybackOrders:{}},settlements=new Map();
 for(const [index,sig] of [source,otherSource].entries()) {
  const settlementSignature=bs58.encode(Buffer.alloc(64,20+index)),proof={mint,programId,signature:settlementSignature,
   settlementSignature,collectionSignature:sig,claimId:String(index+1).repeat(64),expectedLamports:'2000000',
   categoryLamports:['1600000','160000','40000','12000','8000','80000','100000']};
  settlements.set(settlementSignature,proof);
  state.collections[sig]={mint,signature:sig,scope:'per-mint-v3',status:'collected',onchainVerified:true,programId,router,
   claimId:proof.claimId,collectedLamports:proof.expectedLamports};
  state.v3Settlements[sig]={...proof,status:'finalized',allocationPlan:v3AllocationPlan({launch,settlement:proof})};
 }
 const effects={quotes:0,proofs:0,priceSignatures:0,submits:0},connection={getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null}]})};let response,interleave=null;
 const store={read:async()=>structuredClone(state),update:async work=>{if(interleave){const inject=interleave;interleave=null;inject(state);}return work(state);}};
 const env={SOLANA_CLUSTER:'devnet',FUNDED_V3_BUYBACK_ENABLED:'true',FUNDED_V3_BUYBACK_AGGREGATION_ENABLED:'true',
  FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),FUNDED_V3_BUYBACK_LOOKUP_TABLE:String(key(90))};
 const args={body:async()=>({}),store,solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',v3AuthorityKeypair:()=>authority,
  respond:(_res,status,result)=>{response={status,result};},env,originAllowed:()=>true,connectionFactory:()=>connection,
  verifyReadiness:async()=>({ready:true,configuredRouter:router}),loadSettlement:async({signature})=>settlements.get(signature),
  quote:async()=>{effects.quotes++;throw Error('No new quote may replace a retained original.');},
  loadProof:async({signature})=>{effects.proofs++;return{signature,status:'finalized',finalized:true,vaultDebitVerified:true,
   burnInstructionVerified:true,balanceDeltaVerified:true,spentLamports:'4000'};},
  submit:async({transaction})=>{effects.submits++;return bs58.encode(transaction.signatures[0]);}};
 return {state,args,env,connection,effects,authority,price,setInterleave:fn=>{interleave=fn;},
  invoke:async target=>{await createV3BuybackRoutes(args)({method:'POST'},{},new URL(`http://local/api/tokens/${mint}/v3-buyback/${target}`));return response;}};
}

test('platform recovery re-proves the retained labeled original without a quote or replacement',async()=>{
 const f=routeFixture(),row=original({burnInstructionVerified:false});f.state.v3BuybackOrders[source]=row;
 const result=await f.invoke(source);
 assert.equal(f.effects.proofs,1);assert.equal(f.effects.quotes,0);assert.equal(f.effects.submits,0);
 assert.equal(result.status,200);assert.equal(result.result.signature,row.signature);
 assert.equal(result.result.signedTransaction,row.signedTransaction);assert.equal(result.result.buybackId,row.buybackId);
 assert.equal(Object.keys(f.state.v3BuybackOrders).length,1);
});

test('an unverified finalized aggregate original blocks direct replacement and stays visible for aggregate recovery',async()=>{
 const f=routeFixture(),aggregate=aggregateBuybackSource(mint),row=original({collectionSignature:aggregate,sourceKind:'aggregate-collections',
  sourceBudgets:[{source,amountLamports:'100000'},{source:otherSource,amountLamports:'100000'}],burnInstructionVerified:false});
 f.state.v3BuybackOrders[aggregate]=row;
 assert.equal(activeAggregateOrder(f.state,mint),row);
 const pending=aggregatePendingBuybacks(f.state,[{mint,sourceCollectionSignature:source,amountLamports:'100000'}],programId,true);
 assert(pending.some(item=>item.sourceCollectionSignature==='aggregate'&&item.status==='verification-pending'));
 const result=await f.invoke(source);assert.equal(result.status,409);assert.equal(f.effects.quotes,0);assert.equal(f.effects.proofs,0);
 assert.equal(f.state.v3BuybackOrders[aggregate].signedTransaction,row.signedTransaction);
});

test('an unverified finalized individual original blocks aggregation before a new quote',async()=>{
 const f=routeFixture(),row=original({vaultDebitVerified:false});f.state.v3BuybackOrders[source]=row;
 const pending=aggregatePendingBuybacks(f.state,[{mint,sourceCollectionSignature:source,amountLamports:'100000'},
  {mint,sourceCollectionSignature:otherSource,amountLamports:'100000'}],programId,true);
 assert(!pending.some(item=>item.sourceCollectionSignature==='aggregate'));
 const result=await f.invoke('aggregate');assert.equal(result.status,409);assert.match(result.result.error,/reconcil/i);
 assert.equal(f.effects.quotes,0);assert.equal(f.effects.submits,0);
 assert.equal(f.state.v3BuybackOrders[source].signedTransaction,row.signedTransaction);
});

function prepareSyntheticAggregate(f) {
 const vault=deriveMintVaultsV3(programId,mint)[6],keys=Array.from({length:25},(_,n)=>({pubkey:key(100+n),isSigner:false,isWritable:false}));
 for(const [n,pubkey] of [[0,V3_DEVNET_FUNDED_POOL],[1,vault],[3,V3_DEVNET_FUNDED_MINT],[4,NATIVE_MINT],
  [5,getAssociatedTokenAddressSync(V3_DEVNET_FUNDED_MINT,vault,true,TOKEN_PROGRAM_ID)],
  [6,getAssociatedTokenAddressSync(NATIVE_MINT,vault,true,TOKEN_PROGRAM_ID)],[11,TOKEN_PROGRAM_ID],[12,TOKEN_PROGRAM_ID],
  [13,SystemProgram.programId],[14,ASSOCIATED_TOKEN_PROGRAM_ID],[16,PUMP_AMM_PROGRAM_ID]])keys[n].pubkey=pubkey;
 for(const [owner,ata] of [[9,10],[18,17],[23,24]])keys[ata].pubkey=getAssociatedTokenAddressSync(NATIVE_MINT,keys[owner].pubkey,true,TOKEN_PROGRAM_ID);
 keys[1].isSigner=true;
 const data=Buffer.alloc(25);Buffer.from([102,6,61,18,1,218,235,234]).copy(data);data.writeBigUInt64LE(10n,8);data.writeBigUInt64LE(10000n,16);
 const quoted={baseTokenProgram:TOKEN_PROGRAM_ID,spendableQuoteIn:'10000',minBaseAmountOut:'10',maxTotalDebit:'10000',
  pumpBuyInstruction:new TransactionInstruction({programId:PUMP_AMM_PROGRAM_ID,keys,data})};
 const id=v3BuybackId([source,otherSource]),built=buildV3BuybackInstruction({programId,sourceMint:mint,
  authority:f.authority.publicKey,creator:String(key(3)),priceSigner:f.price.publicKey,buybackId:id,...quoted});
 const setup=v3BuybackFeeSetup({pumpBuyInstruction:quoted.pumpBuyInstruction,authority:f.authority.publicKey});
 const addresses=[...new Map([...setup,built.instruction].flatMap(ix=>[ix.programId,...ix.keys.filter(row=>!row.isSigner).map(row=>row.pubkey)]).map(pubkey=>[String(pubkey),pubkey])).values()];
 const table=new AddressLookupTableAccount({key:key(90),state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:0,
  lastExtendedSlotStartIndex:0,authority:null,addresses}}),aggregate=aggregateBuybackSource(mint);
 f.state.v3BuybackOrders[aggregate]={status:'queued',mint,collectionSignature:aggregate,sourceKind:'aggregate-collections',
  sourceBudgets:[{source,amountLamports:'100000'},{source:otherSource,amountLamports:'100000'}],
  programId,approvedHash:'a'.repeat(64),buybackId:id.toString('hex'),maxTotalDebit:'200000',round:1,cycleId:'synthetic-cycle'};
 Object.assign(f.env,{FUNDED_DEVNET_BUYBACK_PRICE_SIGNER:String(f.price.publicKey),FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_URL:'https://offline-price.invalid'});
 const priceConfig=Buffer.concat([createHash('sha256').update('account:BuybackPriceConfig').digest().subarray(0,8),f.price.publicKey.toBuffer()]);
 Object.assign(f.connection,{getAddressLookupTable:async()=>({value:table}),
  getLatestBlockhashAndContext:async()=>({context:{slot:10},value:{blockhash:String(key(4)),lastValidBlockHeight:1000}}),
  getFeeForMessage:async()=>({context:{slot:10},value:10000}),getBalance:async()=>4000000000,
  getMinimumBalanceForRentExemption:async()=>1000,getBlockHeight:async()=>100,
  isBlockhashValid:async()=>({context:{slot:10},value:true}),getGenesisHash:async()=>SOLANA_GENESIS.devnet,
  getAccountInfo:async address=>String(address)===String(priceConfigAddress(programId))?{owner:new PublicKey(programId),data:priceConfig}:null});
 f.args.quote=async()=>{f.effects.quotes++;return quoted;};
 f.args.requestPriceSignature=async(_url,input)=>{
  f.effects.priceSignatures++;const tx=VersionedTransaction.deserialize(Buffer.from(JSON.parse(input.body).transaction,'base64'));
  tx.sign([f.price]);return{ok:true,json:async()=>({signature:Buffer.from(tx.signatures[1]).toString('base64')})};
 };
 f.args.loadProof=async()=>null;
 return aggregate;
}

test('aggregate durable commit refuses an unverified finalized original appearing after quote review',async()=>{
 const f=routeFixture(),aggregate=prepareSyntheticAggregate(f),retained=original({finalized:false});
 f.setInterleave(state=>{state.v3BuybackOrders[source]=structuredClone(retained);});
 const result=await f.invoke('aggregate');
 assert.equal(f.effects.quotes,1);assert.equal(f.effects.priceSignatures,1,'The conflict is introduced after independent quote review.');
 assert.equal(result.status,409);assert.equal(f.effects.submits,0);
 assert.equal(f.state.v3BuybackOrders[aggregate].signature,undefined);
 assert.deepEqual(f.state.v3BuybackOrders[source],retained);
});

test('worker recovers a labeled original without price approval and never schedules a verified terminal as pending',async()=>{
 const f=routeFixture(),row=original({burnInstructionVerified:false});f.state.v3BuybackOrders[source]=row;
 const status=v3BuybackPendingStatus(row,100000n,'awaiting-v3-buyback-executor');assert.equal(status,'verification-pending');
 const pending={mint,sourceCollectionSignature:source,status,amountLamports:null};
 assert.equal(shouldAttemptV3Buyback(pending,{triggerReached:false,retryAt:999999,now:1}),true);
 let requests=0;const result=await attemptV3Buyback({pending:[pending],priceSignerReady:false,triggerReached:false,
  retryAt:new Map(),mintCooldown:new Map([[mint,999999]]),now:()=>1,request:async()=>{requests++;return f.invoke(source);}});
 assert.equal(requests,1);assert.equal(result.attemptFailed,false);assert.equal(f.effects.proofs,1);
 assert.equal(f.effects.quotes,0);assert.equal(f.effects.priceSignatures,0);assert.equal(f.effects.submits,0);
 const verified=f.state.v3BuybackOrders[source];assert.equal(v3BuybackPendingStatus(verified,96000n,'fallback'),'finalized');
 assert.equal(shouldAttemptV3Buyback({...pending,status:'finalized'},{triggerReached:true}),false);
 assert.equal(verified.signedTransaction,row.signedTransaction);assert.equal(verified.buybackId,row.buybackId);
});

test('a labeled original with unavailable native proof retains its exact saved wire and cannot replace or spend',async()=>{
 const f=routeFixture(),row=original({finalized:false});f.state.v3BuybackOrders[source]=structuredClone(row);
 f.args.loadProof=async()=>{f.effects.proofs++;return null;};
 const result=await f.invoke(source);assert.equal(result.status,409);assert.equal(f.effects.proofs,1);
 assert.equal(f.effects.quotes,0);assert.equal(f.effects.submits,0);assert.deepEqual(f.state.v3BuybackOrders[source],row);
});

test('unproved platform originals cannot release daily spend holds or create new free budget',()=>{
 const row=original({vaultDebitVerified:false}),state={v3BuybackOrders:{[source]:row}},policy={dailyCapLamports:20000n};
 assert.throws(()=>remainingBuybackDailyBudget(state,programId,policy),/missing its spending proof/);
 row.status='verification-pending';assert.equal(remainingBuybackDailyBudget(state,programId,policy),10000n);
 Object.assign(row,{status:'finalized',finalized:true,vaultDebitVerified:true,burnInstructionVerified:true});
 assert.equal(remainingBuybackDailyBudget(state,programId,policy),16000n);
});

test('an unverified onchain-policy original remains in worker status when its current vault is empty or unavailable',async()=>{
 for(const unavailable of [false,true]) {
  const row=original({sourceKind:'onchain-policy',collectionSignature:'onchain:'+mint,finalized:false}),state={v3BuybackOrders:{one:row}};
  let response;
  const invoke=async()=>{
   const handle=createRewardStatusRoutes({store:{read:async()=>state},automaticRewardStore:{readWorkerHealth:async()=>({})},
    solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',connectionFactory:()=>({}),requireAuthorized:()=>true,
    readProgramReadiness:async()=>({ready:true,programId}),env:{SOLANA_CLUSTER:'devnet',FUNDED_V3_BUYBACK_ENABLED:'true',
     FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    readBuybackDashboard:async()=>({status:unavailable?'unavailable':'verified',unindexedStatus:unavailable?'unavailable':'verified',
     unindexedVaults:unavailable?[]:[{mint,status:'verified',pendingLamports:'0'}],vaults:[],triggerReached:false}),
    respond:(_res,status,result)=>{response={status,result};}});
   await handle({method:'GET'},{},new URL('http://local/api/buyback/status?wait=worker'));return response;
  };
  const pending=await invoke();assert.equal(pending.status,200);
  assert.deepEqual(pending.result.pending,[{mint,sourceCollectionSignature:'onchain',amountLamports:null,status:'verification-pending'}]);
  assert.equal(pending.result.executionReady,false);assert(!JSON.stringify(pending.result).includes(row.signedTransaction));
  row.finalized=true;assert.deepEqual((await invoke()).result.pending,[]);
 }
});
