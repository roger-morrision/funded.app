import test from 'node:test';
import assert from 'node:assert/strict';
import {selectFreshNativeLifecycle,assertFreshTransactions} from '../scripts/devnet-e2e/fresh-native-lifecycle.mjs';
import {assertFreshTradeDebit,createFreshNativeTradeSigningGuard} from '../scripts/devnet-e2e/fresh-native-trade.mjs';
import {readFile} from 'node:fs/promises';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';import bs58 from 'bs58';
import {createChain} from '../scripts/devnet-e2e/chain.mjs';
import {v3BuybackId} from '../server/v3-buyback-instruction.mjs';
const mint='QqvonqUsVNXXkvYi9qd8o3X3hYgTQMbQHRBsTnC969d',source='2'.repeat(88);
const readyContext=target=>({api:{get:async()=>({status:200,data:{cluster:'devnet',
 mints:[{mint:target,scope:'per-mint-v3',collectionStatus:null}],pendingV3Collections:[],pendingV3Settlements:[]}})}});
function fixture(){
  const identity={cluster:'devnet',programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',approvedHash:'a'.repeat(64)};
  const funded=(signature,amount)=>({mint,collectionSignature:source,status:'finalized',signature,amount,recipient:'recipient',balanceDeltaVerified:true});
  const state={collections:{[source]:{mint,signature:source,status:'collected',scope:'per-mint-v3',cluster:'devnet',programId:identity.programId,collectedLamports:1000000,onchainVerified:true,slot:101}},
    v3Settlements:{[source]:{mint,collectionSignature:source,status:'finalized',settlementSignature:'3'.repeat(88),slot:102,allocationPlan:{protocol:{buybackLamports:'50000'}}}},
    v3OperationsPayout:{[source]:funded('4'.repeat(88),'80000')},v3CommunityFunding:{[source]:funded('5'.repeat(88),'40000')},
    v3HolderRewardFunding:{[source]:funded('6'.repeat(88),'300000')},
    v3BuybackOrders:{order:{mint,programId:identity.programId,collectionSignature:source,status:'finalized',signature:'7'.repeat(88),
      buybackId:v3BuybackId([source],1).toString('hex'),maxTotalDebit:'50000',burnedBaseUnits:'10',spentLamports:'50000'}}};
  const ledger={rewardPools:{[`v3:${source}`]:{mint,amount:'300000',fundingSignature:'6'.repeat(88),status:'assigned',scheduleId:'fresh',balanceDeltaVerified:true}},
    schedules:{fresh:{id:'fresh',mint,kind:'holder',status:'paid',poolIds:[`v3:${source}`],manifest:{totalAmount:'300000',leaves:[{recipient:'recipient',amount:'300000'}]},
      payments:{recipient:{signature:'8'.repeat(88),amount:'300000',finalized:true,balanceDeltaVerified:true}}}}};
  return {before:{...identity,slot:100,state:{},ledger:{}},after:{...identity,slot:110,state,ledger},mint,collectionSignature:source};
}
test('fresh lifecycle selects only a newly funded source, assigned holder pool and source-bound buyback',()=>{
  const selected=selectFreshNativeLifecycle(fixture());
  assert.equal(selected.collection.signature,source);assert.equal(selected.schedule.id,'fresh');
  assert.equal(selected.buybackKey,'order');assert.equal(selected.signatures.length,7);
});
test('historical collection, payout, schedule and buyback signatures cannot satisfy fresh acceptance',()=>{
  for(const mutate of [
    x=>{x.before.state.collections={[source]:x.after.state.collections[source]};},
    x=>{x.after.state.collections[source].slot=100;},
    x=>{x.before.ledger.schedules={fresh:x.after.ledger.schedules.fresh};},
    x=>{x.before.state.v3OperationsPayout={old:{signature:'4'.repeat(88)}};},
    x=>{x.before.state.v3BuybackOrders={old:{signature:'7'.repeat(88)}};},
  ]){const x=fixture();mutate(x);assert.throws(()=>selectFreshNativeLifecycle(x));}
});
test('a previously indexing unfrozen schedule can pay a newly collected pool with fresh receipts',()=>{
  const x=fixture();x.before.ledger.schedules={fresh:{id:'fresh',status:'indexing',mint,kind:'holder',payments:{}}};
  assert.equal(selectFreshNativeLifecycle(x).poolId,`v3:${source}`);
});

test('fresh holder allocation accounts for explicit proportional rounding dust retained in the vault',()=>{
 const x=fixture(),schedule=x.after.ledger.schedules.fresh;
 schedule.manifest.totalAmount='299999';schedule.manifest.leaves=[{recipient:'recipient',amount:'150000'},{recipient:'second',amount:'149999'}];
 schedule.payments.second={signature:'9'.repeat(88),amount:'149999',finalized:true,balanceDeltaVerified:true};schedule.remainderAmount='1';
 assert.equal(selectFreshNativeLifecycle(x).schedule.remainderAmount,'1');
 for(const remainder of ['2','300000','-1','invalid']){schedule.remainderAmount=remainder;assert.throws(()=>selectFreshNativeLifecycle(x));}
});
test('fresh lifecycle rejects missing or conflicting positive funding and source attribution',()=>{
  for(const mutate of [
    x=>{x.after.state.v3CommunityFunding[source].amount='0';},
    x=>{x.after.state.v3HolderRewardFunding[source].collectionSignature='other';},
    x=>{x.after.ledger.schedules.fresh.poolIds=['old'];},
    x=>{x.after.ledger.rewardPools[`v3:${source}`].fundingSignature='old';},
    x=>{x.after.state.v3BuybackOrders.order.collectionSignature='aggregate';},
    x=>{x.after.state.v3BuybackOrders.order.burnedBaseUnits='0';},
    x=>{x.after.state.v3BuybackOrders.order.buybackId='a'.repeat(64);},
    x=>{x.after.state.v3BuybackOrders.order.maxTotalDebit='50001';},
    x=>{x.after.ledger.schedules.fresh.manifest.totalAmount='1';},
    x=>{x.after.state.collections[source].status='verification-pending';},
  ]){const x=fixture();mutate(x);assert.throws(()=>selectFreshNativeLifecycle(x));}
});
test('fresh receipt verification requires successful finalized transactions after the actual baseline slot',async()=>{
  for(const tx of [null,{slot:100,meta:{err:null},transaction:{signatures:[source]}},
    {slot:101,meta:{err:{}},transaction:{signatures:[source]}},
    {slot:101,meta:{err:null},transaction:{signatures:['other']}}]){
    await assert.rejects(assertFreshTransactions({connection:{getTransaction:async()=>tx},signatures:[source],baselineSlot:100}));
  }
  assert.deepEqual(await assertFreshTransactions({connection:{getTransaction:async()=>({slot:101,meta:{err:null},transaction:{signatures:[source]}})},
    signatures:[source],baselineSlot:100}),[{signature:source,slot:101}]);
});
test('fresh trade simulation refuses a debit above the approved 120m envelope or malformed balances',()=>{
  assert.doesNotThrow(()=>assertFreshTradeDebit(570000000,450000000));
  for(const balances of [[570000000,449999999],[NaN,1],[100,101],[100,'0'],[1.5,0]])
    assert.throws(()=>assertFreshTradeDebit(...balances));
});

test('fresh source waits for the bounded watchdog admission before its only buy submission',async()=>{
  const text=(await readFile(new URL('../scripts/devnet-e2e/fresh-native-trade.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
  const start=text.indexOf('  const chain=createChain('),end=text.indexOf('\n  const after=',start);assert(start>=0&&end>start);
  const submitActual=new Function('createChain','connection','journal','beforeBuySubmission','mint','baselineSlot','payer','trade','quote','FRESH_TRADE_CAP_LAMPORTS','assert','before','createFreshNativeTradeSigningGuard','ctx','beforeBuySigning',
    'return (async()=>{'+text.slice(start,end)+';return buySignature;})();');
  const submit=(...args)=>submitActual(...args,createFreshNativeTradeSigningGuard,readyContext(mint),async()=>{});
  let sends=0,balance=100;const chain=()=>({sendFinalized:async()=>{sends++;return'original-buy';}}),args=[chain,{getBalance:async()=>balance},async()=>{}],quote={id:'quote',expiresAt:new Date(Date.now()+60000).toISOString()},tail=['qa',1,{publicKey:{toBase58:()=> 'payer'}},{instructions:[]},quote,120000000,assert,100];
  await assert.rejects(submit(...args,async()=>{throw Error('The bounded watchdog has not admitted the single buy.');},...tail),/watchdog/);
  assert.equal(sends,0);
  quote.expiresAt=new Date(Date.now()-1).toISOString();
  await assert.rejects(submit(...args,async()=>{},...tail),/quote expired/);assert.equal(sends,0);
  quote.expiresAt=new Date(Date.now()+60000).toISOString();balance=99;
  await assert.rejects(submit(...args,async()=>{},...tail),/payer changed/);assert.equal(sends,0);balance=100;
  let release,admissions=0;const admission=new Promise(resolve=>{release=resolve;});
  const result=submit(...args,async()=>{admissions++;return admission;},...tail);await Promise.resolve();assert.equal(sends,0);assert.equal(admissions,1);
  release();assert.equal(await result,'original-buy');assert.equal(sends,1);
});
test('actual fresh buy helper checks its quote again after a delayed blockhash before any financial signature',async()=>{
 const text=(await readFile(new URL('../scripts/devnet-e2e/fresh-native-trade.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const start=text.indexOf('  const chain=createChain('),end=text.indexOf('\n  const after=',start);
 const executeActual=new Function('createChain','connection','journal','beforeBuySubmission','beforeBuySigning','mint','baselineSlot','payer','trade','quote','FRESH_TRADE_CAP_LAMPORTS','assert','before','createFreshNativeTradeSigningGuard','ctx',
  'return (async()=>{'+text.slice(start,end)+'})();');
 const execute=(...args)=>executeActual(...args,createFreshNativeTradeSigningGuard,readyContext(mint));
 const real=Keypair.fromSeed(new Uint8Array(32).fill(8)),quote={id:'approved',expiresAt:new Date(Date.now()+60000).toISOString()};let signs=0,sends=0,journalled=0;
 const payer={publicKey:real.publicKey,get secretKey(){signs++;return real.secretKey;}};
 const connection={getBalance:async()=>100,getLatestBlockhash:async()=>{await Promise.resolve();quote.expiresAt=new Date(Date.now()-1).toISOString();return{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:50};},
  sendRawTransaction:async wire=>{sends++;return bs58.encode(Transaction.from(wire).signature);},confirmTransaction:async()=>({value:{err:null}}),getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}})};
 const trade={instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})]};
 await assert.rejects(execute(createChain,connection,async()=>{journalled++;},async()=>{},async()=>{},mint,1,payer,trade,quote,120000000,assert,100),/quote expired/);
 assert.deepEqual({signs,sends,journalled},{signs:0,sends:0,journalled:0});
});
