import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {createCoinLoadingController} from '../src/app/controllers/coin-loading.js';
import {createCoinStateController} from '../src/app/controllers/coin-state.js';
import {renderCoinActivityTab} from '../src/features/coin/activity-view.js';
import {buildObservedCandles} from '../src/features/coin/chart-data.js';

const mint='22PQnuHWfXVeAKn7M2MZ8DUhUv8MntupPSa9YVrcmJHc';
const signature='5CJvFjADpt5VPx5op2gthwPi9Kp67tgBtbchacXGbFtrDPJ9MSjM4g8PJ6wJJDgaT5efFtk4rMk3jWPJeNNPt894';
const history={available:true,data:{mint,cluster:'devnet',coverage:'complete',poolHistoryCoverage:'unavailable',
  poolTradeCount24h:0,volume24hSol:0.493827159,buyVolume24hSol:0.493827159,sellVolume24hSol:0,
  tradeCount24h:1,buyCount24h:1,sellCount24h:0,recentTrades:[{signature,route:'curve',side:'buy',
    blockTime:1796970126,solLamports:'493827159',tokenAmountRaw:'399813033005911',trader:mint}]}};

function fixture(t,market=Promise.resolve(history)) {
  const previousDocument=globalThis.document;
  globalThis.document={querySelector:()=>null,querySelectorAll:()=>[],body:{classList:{toggle(){}}}};
  t.after(()=>{if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;});
  t.mock.method(console,'error',()=>{});
  const fields=new Map();
  const state={coinLoadId:0,APP_CLUSTER:'devnet',EXPLORE_CLUSTER:'devnet',Buffer,
    TOKEN_METADATA_PROGRAM_ID:'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s',
    coinSolUsdValues:{spot:NaN,marketCap:NaN,supply:NaN},
    apiRequest:async path=>path.endsWith('/market-activity')?market:{available:false,data:null},
    getSolana:async()=>({PublicKey,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}),
    getExploreConnection:async()=>({getMultipleAccountsInfoAndContext:async()=>{throw Error('Snapshot RPC unavailable');},getAccountInfo:async()=>null}),
    fetchTokenAccountSample:async()=>({accounts:[]}),verifiedLaunchPolicyForMint:()=>null,verifiedRegistryLaunch:()=>null,
    shortAddress:value=>value,setCoinField:(key,value)=>fields.set(key,value),
    formatCoinUsd:value=>`${value} SOL`,formatCoinSnapshotUsd:()=>'$—',
    renderOnChainUnavailable(){state.coinTradeEstimate=null;state.coinActivity={status:'unavailable'};state.coinMarketActivity={status:'unavailable',trades:[]};},
  };
  for(const name of ['loadCoinChat','renderCoinRewardsPolicy','renderCoinRegistryIdentity','renderCoinSummary',
    'renderCoinPricePath','renderCoinFlow','renderCoinPulse','setCoinTabLabels','renderCoinActivityTab'])state[name]=()=>{};
  Object.assign(state,createCoinStateController(state));
  return {state,fields,load:createCoinLoadingController(state).loadCoinOnChain};
}

test('a failed Devnet snapshot still renders independently confirmed trade counts and receipts',async t=>{
  const {state,fields,load}=fixture(t);
  await load(mint);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.coinMarketActivity.status,'ready');
  assert.equal(state.coinMarketActivity.trades[0].signature,signature);
  assert.equal(state.coinMarketActivity.volume24hSol,0.493827159);
  assert.equal(fields.get('#coin-trade-count'),'1');
  assert.equal(fields.get('#coin-trade-breakdown'),'1 buys · 0 sells');
  assert.equal(state.coinTradeEstimate,null);
  assert.equal(state.coinActivity.status,'unavailable');
  assert.ok(Number.isNaN(state.coinMarketActivity.decimals),'failed mint reads must not guess token decimals');
  assert.ok(Number.isNaN(state.coinSolUsdValues.spot));
  const activity={innerHTML:'',querySelector:()=>null};
  renderCoinActivityTab({coinMarketActivity:state.coinMarketActivity,coinActivity:state.coinActivity,
    COIN_TRADE_COLUMNS:[],coinTradeSort:{key:'date',direction:'desc'}},{
    document:{querySelector:selector=>selector==='#coin-activity-list'?activity:null},
    updateCoinTradeFilterPanel(){},coinTradeFilterValues:()=>({decimals:NaN}),getCoinMintAddress:()=>mint,
    formatCoinSnapshotUsd:()=>'$—',formatCoinUsd:value=>`${value} SOL`,formatOnchainAge:()=> 'Just now',
    exploreExplorer:path=>`https://explorer.solana.com/${path}?cluster=devnet`,loadVerifiedTokenLogos(){},
  });
  assert.ok(activity.innerHTML.includes(signature));
  assert.match(activity.innerHTML,/0\.493827/);
  assert.match(activity.innerHTML,/— <small>TOKEN<\/small>/);
  assert.equal(activity.innerHTML.includes('399813033005911'),false);
  assert.match(buildObservedCandles(state.coinMarketActivity.trades,{decimals:state.coinMarketActivity.decimals}).reason,/decimals could not be verified/);
});

test('independent recovery names verified pool history when the reserve stage is unavailable',async t=>{
  const poolHistory={available:true,data:{...history.data,poolTradeCount24h:1,poolHistoryCoverage:'complete',
    recentTrades:[{...history.data.recentTrades[0],route:'pool'}]}};
  const {state,fields,load}=fixture(t,Promise.resolve(poolHistory));
  await load(mint);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.coinMarketActivity.status,'ready');
  assert.equal(state.coinMarketActivity.graduated,true);
  assert.equal(state.coinMarketActivity.trades[0].route,'pool');
  assert.equal(fields.get('#coin-volume-source'),'Launch and pool trades · last 24h');
});

test('a late trade response after a failed snapshot cannot paint a different token',async t=>{
  let finish;
  const {state,fields,load}=fixture(t,new Promise(resolve=>{finish=resolve;}));
  await load(mint);
  state.coinLoadId++;
  state.coinMarketActivity={status:'loading',trades:[]};
  finish(history);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.coinMarketActivity.status,'loading');
  assert.deepEqual(state.coinMarketActivity.trades,[]);
  assert.equal(fields.has('#coin-trade-count'),false);
});
