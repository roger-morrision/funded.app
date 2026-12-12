import test from 'node:test';
import assert from 'node:assert/strict';
import {startLiveAccountFeed} from '../server/live/account-feed.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
const a='11111111111111111111111111111111',b='So11111111111111111111111111111111111111112';
const info={data:Buffer.from([1]),owner:{toBase58:()=>a},lamports:1,executable:false};

for(const cluster of ['devnet','mainnet-beta'])test(`${cluster}: dynamic subscriptions repair missed events and reject old slots`,async()=>{
  let wanted=[{address:a,mint:a}],slot=10;const callbacks=new Map(),removed=[],events=[];
  const connection={getGenesisHash:async()=>SOLANA_GENESIS[cluster],onAccountChange:(key,cb)=>{callbacks.set(key.toBase58(),cb);return key.toBase58();},
    removeAccountChangeListener:async id=>removed.push(id),getMultipleAccountsInfoAndContext:async keys=>({context:{slot},value:keys.map(()=>({...info,lamports:slot}))})};
  const feed=await startLiveAccountFeed({cluster,rpcUrl:'unused',wsUrl:'wss://example.invalid',accounts:[],getAccounts:async()=>wanted,
    connectionFactory:()=>connection,notify:(mint,freshness)=>events.push({mint,...freshness}),reconcileIntervalMs:60000});
  try{
    await feed.reconcile();assert.equal(events.at(-1).sourceSlot,10);
    callbacks.get(a)(info,{slot:9});assert.equal(events.at(-1).sourceSlot,10);
    wanted=[{address:b,mint:b}];await feed.reconcile();
    assert.deepEqual(removed,[a]);assert.equal(feed.stats().subscriptions,1);
    slot=15;await feed.reconcile();assert.equal(events.at(-1).sourceSlot,15);
    assert.equal(events.at(-1).cluster,cluster);
  }finally{await feed.stop();}
  assert.equal(removed.at(-1),b);
});

test('a failed reconciliation retains subscriptions and recovers on the next attempt',async()=>{
  let fail=true;const events=[];
  const feed=await startLiveAccountFeed({cluster:'devnet',rpcUrl:'unused',wsUrl:'wss://example.invalid',accounts:[{address:a,mint:a}],
    connectionFactory:()=>({getGenesisHash:async()=>SOLANA_GENESIS.devnet,onAccountChange:()=>1,removeAccountChangeListener:async()=>{},
      getMultipleAccountsInfoAndContext:async()=>{if(fail)throw Error('offline');return {context:{slot:25},value:[info]};}}),notify:(_mint,event)=>events.push(event)});
  try{await feed.reconcile();assert.equal(feed.stats().reconcileFailures,1);fail=false;await feed.reconcile();assert.equal(events.at(-1).sourceSlot,25);}
  finally{await feed.stop();}
});
test('a WebSocket peer on another cluster is rejected before account subscriptions',async()=>{
  let subscribed=false;
  const options={cluster:'devnet',rpcUrl:'https://devnet.invalid',wsUrl:'wss://mainnet.invalid',accounts:[{address:a,mint:a}],
    connectionFactory:url=>({getGenesisHash:async()=>url.includes('mainnet')?SOLANA_GENESIS['mainnet-beta']:SOLANA_GENESIS.devnet,onAccountChange:()=>{subscribed=true;return 1;},removeAccountChangeListener:async()=>{}})};
  await assert.rejects(startLiveAccountFeed(options),/network mismatch/i);assert.equal(subscribed,false);
});
test('demand arriving during HTTP repair schedules subscription reconciliation immediately after it',async()=>{
  let wanted=[{address:a,mint:a}],finish,first=true;const subscribed=[];
  const feed=await startLiveAccountFeed({cluster:'devnet',rpcUrl:'https://rpc.invalid',wsUrl:'wss://rpc.invalid',accounts:[],getAccounts:async()=>wanted,
    connectionFactory:()=>({getGenesisHash:async()=>SOLANA_GENESIS.devnet,onAccountChange:key=>{subscribed.push(key.toBase58());return 1;},removeAccountChangeListener:async()=>{},
      getMultipleAccountsInfoAndContext:async keys=>{if(first){first=false;return new Promise(resolve=>{finish=resolve;});}return {context:{slot:10},value:keys.map(()=>info)};}})});
  try{
    const repair=feed.reconcile();await new Promise(resolve=>setImmediate(resolve));
    wanted=[{address:b,mint:b}];void feed.reconcile();finish({context:{slot:10},value:[info]});await repair;
    assert.equal(subscribed.at(-1),b);
  }finally{await feed.stop();}
});
