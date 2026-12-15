import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {Connection,PublicKey,Transaction} from '@solana/web3.js';
import {createDiscoveryRoutes} from '../server/routes/discovery.mjs';
import {createTokenMarketRoutes} from '../server/routes/token-market.mjs';
import {createMainnetMarketRoutes} from '../server/routes/mainnet-market.mjs';
import {createWalletHoldingsRoute} from '../server/routes/wallet-holdings.mjs';
import {deriveMintRouterV3} from '../mint-router-v3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {loadFinalizedV3PumpCollection} from '../server/v3-finalized-collection.mjs';
import {loadFinalizedV3Settlement} from '../server/v3-settlement-proof.mjs';
import {buildV3PolicySettlement} from '../server/v3-policy-builders.mjs';
import {verifyRecordedV3Settlements} from '../server/v3-settlement-status.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import deletedMints from '../config/deleted-devnet-mints.json' with {type:'json'};

const address=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
const programId=address(1), mint=address(2), authority=address(3), creator=address(4);
const signature='2'.repeat(88), genesis=async()=>SOLANA_GENESIS.devnet;
const split={operationsPercent:40,referralLevelPercents:[3,1.25,.75],communityPercent:20,buybackPercent:10,agencyPercent:25};
const reject=async()=>{throw Error('provider unavailable');};
const http=work=>processLifecycle.runRoot({group:'http',name:'test-read-request'},work);
const endpoint=path=>new URL(path,'http://localhost');
async function inspectDrain(pending, owner=()=>processLifecycle.drain('http')) {
  let drained=false;
  const drain=owner().then(()=>{drained=true;});
  await turn();
  try {assert.equal(drained,false);}
  finally {for(const raw of pending)raw.resolve(null);await drain;}
}

test('Discovery drains both registry writes and the visible holder and ATH refreshes', async () => {
  const pending=Array.from({length:4},()=>Promise.withResolvers());
  const started=[];
  const work=index=>{started.push(index);return pending[index].promise;};
  const state={launches:{[mint]:{mint,cluster:'mainnet-beta',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3'}}}};
  const route=createDiscoveryRoutes({solanaCluster:'mainnet-beta',
    store:{read:async()=>state,readMarketActivity:async()=>null,writeMarketActivity:()=>work(0)},
    tokenCache:{read:async()=>new Map(),upsert:()=>work(1)},
    freeMarketData:{dexTokens:async()=>new Map([[mint,{pairAddress:'pool',priceUsd:1,marketCapUsd:10,volume24hUsd:25}]]),
      jupToken:()=>work(2),geckoOhlcv:()=>work(3)},respond:()=>{}});
  await route({method:'GET'},{},endpoint('/api/pump/explore'));
  assert.deepEqual(started.sort(),[0,1,2,3]);
  assert.equal(typeof route.stop,'function');
  route.stop();
  await inspectDrain(pending,route.drain);
  await route({method:'GET'},{},endpoint('/api/pump/explore?limit=3'));
  assert.equal(started.length,4);
});

test('Discovery market warming joins a deferred activity write after the response',async()=>{
  const pending=Promise.withResolvers();
  let written=false;
  const route=createTokenMarketRoutes({solanaCluster:'devnet',solanaRpcUrl:'http://localhost',
    clientKey:()=>'',makeMarketConnection:()=>({getGenesisHash:genesis}),
    readMarketActivity:async()=>({coverage:'complete'}),readRankingQuote:async()=>null,
    store:{chargeRpcRate:async()=>true,writeMarketActivity:()=>{written=true;return pending.promise;}}});
  const started=await http(()=>route.warmMarketActivity([deletedMints[0],mint]));
  await turn();
  assert.equal(written,true);
  await inspectDrain([pending]);
  assert.equal(started,1);
});

test('token market rejects deleted Devnet requests before provider work and preserves Mainnet addresses',async t=>{
  const deleted=deletedMints[0],calls=[];
  t.mock.method(Connection.prototype,'getAccountInfo',async()=>{calls.push('creator');return null;});
  t.mock.method(Connection.prototype,'getGenesisHash',async()=>{calls.push('onchain');throw Error('provider unavailable');});
  t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected network access');});
  const match=(path,_method,pattern)=>pattern.exec(path)?.[1];
  const persisted={mint:deleted,cluster:'devnet',observedAt:new Date().toISOString(),coverage:'complete',poolHistoryCoverage:'complete',observedCoverage:'complete',tradeCount24h:null};
  let response;
  const routes=createTokenMarketRoutes({route:match,solanaCluster:'devnet',solanaRpcUrl:'http://localhost',clientKey:()=>'',
    respond:(_res,status,data)=>{response={status,data};},
    store:{chargeRpcRate:async()=>{calls.push('rate');return true;},readMarketActivity:async()=>{calls.push('persisted');return persisted;}},
    makeTokenConnection:()=>{calls.push('token-rpc');return{getTokenLargestAccounts:async()=>({value:[]})};},
    readMintMetadata:async()=>{calls.push('metadata');return{metadataStatus:'missing'};},readOffchainMetadata:async()=>({status:'missing'}),
    readExternalMarket:async()=>{calls.push('external');return{mint:deleted};}});
  const statuses=[];
  for(const suffix of ['market-activity','external-market','metadata','token-accounts','creator','onchain']){
    assert.equal(await http(()=>routes({method:'GET'},{},endpoint(`/api/tokens/${deleted}/${suffix}`))),true);
    statuses.push(response.status);
  }
  assert.deepEqual(statuses,[404,404,404,404,404,404]);
  assert.deepEqual(calls,[]);
  assert.equal(await http(()=>routes.warmMarketActivity([deleted])),0);
  const mainnet=createTokenMarketRoutes({route:match,solanaCluster:'mainnet-beta',solanaRpcUrl:'http://localhost',clientKey:()=>'',
    respond:(_res,status,data)=>{response={status,data};},store:{chargeRpcRate:async()=>true},
    readExternalMarket:async mint=>({mint,cluster:'mainnet-beta'})});
  await mainnet({method:'GET'},{},endpoint(`/api/tokens/${deleted}/external-market`));
  assert.deepEqual(response,{status:200,data:{mint:deleted,cluster:'mainnet-beta'}});
});

test('wallet trade display hides deleted Devnet mints without changing provider originals or Mainnet history',async()=>{
  const deleted=deletedMints[0],original={wallet:creator,source:'finalized-wallet-pump-trades',coverage:'complete',
    scannedSignatures:2,adjustedMints:[deleted,mint],trades:[{mint:deleted,signature:'deleted'},{mint,signature:'current'},{mint,quoteMint:deleted,signature:'paired'}]};
  const preserved=structuredClone(original);
  for(const cluster of ['devnet','mainnet-beta']){
    let response;
    const route=createTokenMarketRoutes({route:()=>null,solanaCluster:cluster,solanaRpcUrl:'http://localhost',clientKey:()=>'',
      respond:(_res,status,data)=>{response={status,data};},store:{chargeRpcRate:async()=>true},readWalletTrades:async()=>original});
    for(let hit=0;hit<2;hit++){
      await route({method:'GET'},{},endpoint(`/api/wallets/${creator}/trades`));
      assert.equal(response.status,200);
      assert.deepEqual(response.data.trades.map(row=>row.signature),cluster==='devnet'?['current']:['deleted','current','paired']);
      assert.deepEqual(response.data.adjustedMints,cluster==='devnet'?[mint]:[deleted,mint]);
      assert.equal(response.data.scannedSignatures,2);
      assert.deepEqual(original,preserved);
    }
  }
});

test('wallet failure response leaves its accepted balance read owned until settlement',async()=>{
  const pending=Promise.withResolvers();
  let status;
  const route=createWalletHoldingsRoute({connection:()=>({getBalance:()=>pending.promise,getParsedTokenAccountsByOwner:reject}),
    free:{},respond:(_res,code)=>{status=code;}});
  await http(()=>route({method:'GET'},{},endpoint(`/api/wallets/${creator}/holdings`)));
  assert.equal(status,503);
  await inspectDrain([pending]);
});

test('wallet holdings excludes deleted Devnet mints before enrichment and the account limit',async t=>{
  const retired=deletedMints.slice(0,60),all=[...retired,mint];
  const value=all.map(mint=>({account:{data:{parsed:{info:{mint,tokenAmount:{amount:'2000000',uiAmountString:'2',decimals:6}}}}}}));
  const original=structuredClone(value);
  for(const solanaCluster of ['devnet','mainnet-beta']){
    const enrichments=[];let response;
    const route=createWalletHoldingsRoute({solanaCluster,
      connection:()=>({getBalance:async()=>777,getParsedTokenAccountsByOwner:async()=>({value})}),
      tokenCache:{read:async mints=>{enrichments.push(mints);return new Map(mints.map(mint=>[mint,{symbol:'TEST'}]));}},
      free:{dexTokens:async mints=>{enrichments.push(mints);return new Map();},jupPrices:async mints=>{enrichments.push(mints);return new Map(mints.map(mint=>[mint,{priceUsd:3}]));}},
      runBackground:()=>{},respond:(_res,status,data)=>{response={status,data};}});
    for(let hit=0;hit<2;hit++){
      await route({method:'GET'},{},endpoint(`/api/wallets/${creator}/holdings`));
      assert.equal(response.status,200);assert.equal(response.data.solLamports,'777');
      assert.deepEqual(response.data.accounts.map(row=>row.mint),solanaCluster==='devnet'?[mint]:retired);
      assert.equal(response.data.accounts[0].quantity,4);assert.equal(response.data.accounts[0].valueUsd,12);
    }
    assert.deepEqual(enrichments,Array.from({length:3},()=>solanaCluster==='devnet'?[mint]:retired));
    assert.deepEqual(value,original);
  }
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(Connection.prototype,'getBalance',async()=>777);
  t.mock.method(Connection.prototype,'getParsedTokenAccountsByOwner',async()=>({value:value.slice(0,1)}));
  let routed;
  const market=createMainnetMarketRoutes({solanaCluster:'devnet',solanaRpcUrl:'http://localhost',free:{},
    respond:(_res,status,data)=>{routed={status,data};}});
  t.after(market.close);
  await market({method:'GET'},{},endpoint(`/api/wallets/${creator}/holdings`));
  market.close();t.mock.timers.tick(400);await market.drain();
  assert.equal(routed.status,200);assert.equal(routed.data.solLamports,'777');assert.deepEqual(routed.data.accounts,[]);
});

test('market holder fallback returns while the failed pair’s supply read remains owned',async t=>{
  const pending=Promise.withResolvers();
  t.mock.method(Connection.prototype,'getTokenLargestAccounts',reject);
  t.mock.method(Connection.prototype,'getTokenSupply',()=>pending.promise);
  let status;
  const route=createMainnetMarketRoutes({solanaCluster:'mainnet-beta',solanaRpcUrl:'http://localhost',
    free:{geckoTokenInfo:async()=>({holders:{count:2}})},fetchBirdeye:async()=>null,respond:(_res,code)=>{status=code;}});
  t.after(route.close);
  await http(()=>route({method:'GET'},{},endpoint(`/api/tokens/${mint}/holders`)));
  assert.equal(status,200);
  await inspectDrain([pending]);
});

test('Jupiter build rejection leaves its concurrent blockhash read owned',async t=>{
  const pending=Promise.withResolvers();
  t.mock.method(Connection.prototype,'getLatestBlockhash',()=>pending.promise);
  let status;
  const route=createMainnetMarketRoutes({solanaCluster:'mainnet-beta',solanaRpcUrl:'http://localhost',
    store:{chargeRpcRate:async()=>true},clientKey:()=>'',body:async()=>({side:'buy',mint,user:creator,amount:'1',slippageBps:50}),
    tokenCache:{read:async()=>new Map([[mint,{decimals:6}]])},
    free:{jupQuote:async()=>({outAmount:'10'}),jupSwapInstructions:async()=>({error:'unavailable'})},
    respond:(_res,code)=>{status=code;}});
  t.after(route.close);
  await http(()=>route({method:'POST'},{},endpoint('/api/trade/jupiter/build')));
  assert.equal(status,502);
  await inspectDrain([pending]);
});

test('settlement status owns the global router read after program evidence fails',async()=>{
  const pending=Promise.withResolvers();
  const result=await http(()=>verifyRecordedV3Settlements({state:{collections:{[signature]:{scope:'per-mint-v3',cluster:'devnet'}}},
    programId,approvedHash:'a'.repeat(64),connection:{getGenesisHash:genesis},readProgram:reject,verifyGlobal:()=>pending.promise}));
  assert.equal(result.verified,false);
  await inspectDrain([pending]);
});

test('collection proof keeps policy RPC owned when its router read rejects',async()=>{
  const pending=Promise.withResolvers();
  const router=deriveMintRouterV3(programId,mint).address.toBase58();
  const launch={onchainVerified:true,cluster:'devnet',mint,creator:router,creatorWallet:creator,
    pumpFeeRoute:{scope:'per-mint-v3',router,programId,transaction:signature,initialAuthority:authority,protocolSplit:split}};
  await assert.rejects(http(()=>loadFinalizedV3PumpCollection({programId,mint,signature,launch,
    verifyLaunch:async()=>({onchainVerified:true,creator:router,feePayer:creator,signature}),
    connection:{getGenesisHash:genesis,getAccountInfo:key=>key.toBase58()===router?reject():pending.promise}})),/provider unavailable/);
  await inspectDrain([pending]);
});

test('settlement proof keeps policy RPC owned when its claim read rejects',async()=>{
  const pending=Promise.withResolvers();
  const claimId=Buffer.alloc(32,1), expectedLamports=10000000n;
  const options={programId,mint,authority,creator,split,claimId,expectedLamports,signature};
  const expected=buildV3PolicySettlement({...options,auto:true});
  const message=new Transaction({feePayer:new PublicKey(authority),recentBlockhash:address(5)}).add(expected.instruction).compileMessage();
  const preBalances=message.accountKeys.map(()=>20000000);
  const postBalances=preBalances.slice();
  const routerIndex=message.accountKeys.findIndex(key=>key.equals(expected.router.address));
  postBalances[routerIndex]-=Number(expectedLamports);
  const result=await http(()=>loadFinalizedV3Settlement({...options,
    connection:{getTransaction:async()=>({slot:1,meta:{err:null,preBalances,postBalances},transaction:{signatures:[signature],message}})},
    verifyClaim:reject,verifyPolicy:()=>pending.promise}));
  assert.equal(result,null);
  await inspectDrain([pending]);
});
