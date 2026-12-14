import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createCommunityDeliveryRuntime} from '../../server/community-delivery-runtime.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
const gate=()=>{let resolve;return{promise:new Promise(done=>{resolve=done;}),resolve:value=>resolve(value)};};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({recovery=false,wave=false}={}){
 const mint=key(1),authority={publicKey:new PublicKey(key(2))},programId=key(3);
 const record={mint,eligibilityMint:key(4),snapshotBasis:'pump-migration',openingSignature:'opened',
  manifest:{root:'root',expiresAt:200,leaves:Array.from({length:26},(_,index)=>({index,recipient:key(index+20),amount:'1'}))}};
 const app={launches:{[mint]:{mint,onchainVerified:true,cluster:'devnet',creatorWallet:String(authority.publicKey),communityAirdrop:{reservedTokens:26},
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:String(authority.publicKey)}}},communityReserveReceipts:{[mint]:{signature:'funding'}},communityExecutions:{}};
 if(recovery)app.communityExecutions[`community:${mint}:${record.manifest.leaves[10].recipient}`]={signature:'saved',status:'verification-pending'};
 const ledger={communityDrops:{[mint]:record}},f={mint,record,app,ledger,clock:100000,calls:[],inFlight:0,maxInFlight:0,timers:[],gates:new Map(),waves:[],fallbacks:0};
 f.pay=async(_record,leaf)=>{
  f.calls.push(leaf.index);f.inFlight++;f.maxInFlight=Math.max(f.maxInFlight,f.inFlight);
  const waiting=gate();f.gates.set(leaf.index,waiting);
  try{return await waiting.promise;}finally{f.inFlight--;}
 };
 f.prepare=async()=>{ledger.communityDrops[mint]=record;return record;};
 f.scan=async()=>new Map([[mint,{}]]);
 f.createWave=async(_record,leaves)=>{f.waves.push(leaves.map(leaf=>leaf.index));return leaf=>f.pay(_record,leaf);};
 f.runtime=createCommunityDeliveryRuntime({store:{read:async()=>structuredClone(app)},automaticRewardStore:{read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)},
  solanaCluster:'devnet',connection:{getSignatureStatuses:async signatures=>({value:signatures.map(()=>null)})},now:()=>f.clock,
  v3AuthorityKeypair:()=>authority,fundedTokenMint:key(4),logger:{error(){}},
  env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
  scanPools:(...args)=>f.scan(...args),findMigration:async()=> 'migration',serviceFactory:()=>({prepared:async()=>record,prepare:(...args)=>f.prepare(...args)}),
  deliveryFactory:()=>({open:async()=>({status:'opened'}),pay:(...args)=>{f.fallbacks++;return f.pay(...args);},
   ...(wave?{prepareWave:(...args)=>f.createWave(...args)}:{})}),
  scheduleTimeout:(callback,delay)=>{const timer={callback,delay,active:true,unref(){}};f.timers.push(timer);return timer;},
  cancelTimeout:timer=>{timer.active=false;}});
 f.finish=async(index,status='finalized')=>{f.gates.get(index).resolve({status,signature:`signature-${index}`});await flush();};
 f.liveTimers=()=>f.timers.filter(timer=>timer.active);
 return f;
}

test('community delivery overlaps at most four fresh leaves within the eight-leaf page and counts only full proofs',async()=>{
 const f=fixture(),pending=f.runtime.tick();await flush();
 assert.deepEqual(f.calls,[0,1,2,3]);assert.equal(f.maxInFlight,4);assert.equal(f.ledger.communityDeliveryStatus,undefined);
 for(let index=0;index<8;index++)await f.finish(index,index===0?'verification-pending':'finalized');
 await pending;assert.equal(f.calls.length,8);assert.equal(f.maxInFlight,4);
 assert.equal(f.ledger.communityDeliveryStatus.paid,7);assert.equal(f.ledger.communityDeliveryStatus.submitted,1);
 assert.equal(f.ledger.communityDeliveryCursors[f.mint],8);
});

test('community pages prepare two fresh four-leaf waves without per-leaf fallback or early reuse of shared evidence',async()=>{
 const f=fixture({wave:true}),pending=f.runtime.tick();await flush();
 assert.deepEqual(f.waves,[[0,1,2,3]]);assert.deepEqual(f.calls,[0,1,2,3]);assert.equal(f.fallbacks,0);
 for(let index=0;index<3;index++){await f.finish(index);assert.equal(f.waves.length,1);}
 await f.finish(3);assert.deepEqual(f.waves,[[0,1,2,3],[4,5,6,7]]);
 for(let index=4;index<8;index++)await f.finish(index);await pending;
 assert.equal(f.fallbacks,0);assert.equal(f.maxInFlight,4);assert.equal(f.ledger.communityDeliveryStatus.paid,8);
});

test('community fresh wave batching preserves awaited recovery and seven remaining page slots',async()=>{
 const f=fixture({wave:true,recovery:true}),pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[10]);assert.equal(f.waves.length,0);
 await f.finish(10,'verification-pending');assert.deepEqual(f.waves,[[0,1,2,3]]);
 for(let index=0;index<4;index++)await f.finish(index);assert.deepEqual(f.waves,[[0,1,2,3],[4,5,6]]);
 for(let index=4;index<7;index++)await f.finish(index);await pending;assert.equal(f.fallbacks,1);assert.equal(f.calls.length,8);
});

test('live community pages submit the last unsigned recipients without mixing earlier saved proof work into their wave',async()=>{
 const f=fixture({wave:true});f.ledger.communityDeliveryCursors={[f.mint]:24};
 for(const leaf of f.record.manifest.leaves.slice(0,24))f.app.communityExecutions[`community:${f.mint}:${leaf.recipient}`]={signature:`saved-${leaf.index}`,status:'finalized',proof:{finalized:true}};
 const pending=f.runtime.tick();await flush();assert.deepEqual(f.waves,[[24,25]]);assert.deepEqual(f.calls,[24,25]);
 await f.finish(24,'verification-pending');await f.finish(25,'verification-pending');await pending;
 assert.equal(f.ledger.communityDeliveryStatus.paid,0);assert.equal(f.ledger.communityDeliveryStatus.submitted,2);assert.equal(f.ledger.communityDeliveryStatus.retryAfterMs,1000);
});

test('community cursor pages containing only signed rows keep one second cadence while unsigned leaves remain',async()=>{
 const f=fixture({wave:true});
 const originalPay=f.pay;f.pay=async(_record,leaf)=>{f.calls.push(leaf.index);return{status:'unavailable'};};
 for(const leaf of f.record.manifest.leaves.slice(0,24))f.app.communityExecutions[`community:${f.mint}:${leaf.recipient}`]={signature:`saved-${leaf.index}`,status:'finalized',proof:{finalized:true}};
 await f.runtime.tick();assert.deepEqual(f.calls,[]);assert.equal(f.ledger.communityDeliveryCursors[f.mint],8);assert.equal(f.ledger.communityDeliveryStatus.retryAfterMs,1000);
 await f.runtime.tick();await f.runtime.tick();assert.deepEqual(f.calls,[]);assert.equal(f.ledger.communityDeliveryCursors[f.mint],24);
 f.pay=originalPay;const pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[24,25]);await f.finish(24);await f.finish(25);await pending;
});

test('expired community manifests reconcile saved signed leaves even when missed unsigned allocations remain',async()=>{
 const f=fixture({wave:true});f.clock=201000;const leaf=f.record.manifest.leaves[0];
 f.app.communityExecutions[`community:${f.mint}:${leaf.recipient}`]={signature:'original-pending',status:'verification-pending'};
 const pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[0]);await f.finish(0);await pending;
 assert.equal(f.ledger.communityDeliveryStatus.paid,1);assert.equal(f.ledger.communityDeliveryStatus.retryAfterMs,20000);
});

test('unsigned community submission priority still awaits one original recovery slot before the last fresh wave',async()=>{
 const f=fixture({wave:true,recovery:true});f.ledger.communityDeliveryCursors={[f.mint]:24};
 for(const leaf of f.record.manifest.leaves.slice(0,24))if(leaf.index!==10)
  f.app.communityExecutions[`community:${f.mint}:${leaf.recipient}`]={signature:`saved-${leaf.index}`,status:'finalized',proof:{finalized:true}};
 const pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[10]);assert.deepEqual(f.waves,[]);
 await f.finish(10,'verification-pending');assert.deepEqual(f.waves,[[24,25]]);
 await f.finish(24,'verification-pending');await f.finish(25,'verification-pending');await pending;assert.equal(f.calls.length,3);
});

test('common community wave failure or deadline crossing cannot dispatch individual payments',async()=>{
 const failed=fixture({wave:true});failed.createWave=async()=>{throw Error('upstream is unavailable');};
 await failed.runtime.tick();assert.deepEqual(failed.calls,[]);assert(failed.ledger.communityDeliveryStatus.retryAfterMs>=60000);
 const expired=fixture({wave:true}),entered=gate(),held=gate();
 expired.createWave=async(_record,leaves)=>{expired.waves.push(leaves.map(leaf=>leaf.index));entered.resolve();await held.promise;return leaf=>expired.pay(_record,leaf);};
 const pending=expired.runtime.tick();await entered.promise;expired.clock=201000;held.resolve();await pending;
 assert.deepEqual(expired.calls,[]);assert.equal(expired.waves.length,1);assert.equal(expired.ledger.communityDeliveryStatus.paid,0);
});

test('community saved-receipt recovery finishes before four fresh leaves and retains the eight-attempt cap',async()=>{
 const f=fixture({recovery:true}),pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[10]);
 await f.finish(10,'verification-pending');assert.deepEqual(f.calls,[10,0,1,2,3]);
 for(let index=0;index<7;index++)await f.finish(index);
 await pending;assert.equal(f.calls.length,8);assert.equal(f.maxInFlight,4);
});

test('community transport failure stops dispatch and drains every started leaf before releasing singleflight',async()=>{
 const f=fixture(),pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[0,1,2,3]);
 f.gates.get(0).resolve(Promise.reject(Error('upstream is unavailable')));await flush();
 let ended=false;pending.then(()=>{ended=true;});await f.runtime.tick();await f.runtime.tick({preparationOnly:true});
 assert.equal(ended,false);assert.equal(f.inFlight,3);assert.deepEqual(f.calls,[0,1,2,3]);
 await f.finish(1);assert.equal(ended,false);assert.equal(f.inFlight,2);
 await f.finish(2);assert.equal(ended,false);assert.equal(f.inFlight,1);await f.finish(3);await pending;
 assert.equal(f.inFlight,0);assert.equal(f.ledger.communityDeliveryStatus.paid,3);assert(f.ledger.communityDeliveryStatus.retryAfterMs>=60000);
 await f.runtime.tick();assert.deepEqual(f.calls,[0,1,2,3]);
});

test('community expiry crossing stops every fresh leaf beyond the four already started',async()=>{
 const f=fixture(),pending=f.runtime.tick();await flush();assert.deepEqual(f.calls,[0,1,2,3]);
 f.clock=201000;for(let index=0;index<4;index++)await f.finish(index);await pending;
 assert.deepEqual(f.calls,[0,1,2,3]);assert.equal(f.inFlight,0);assert.equal(f.ledger.communityDeliveryStatus.retryAfterMs,20000);
});

test('new or observed live unopened community manifests replace one idle delivery timer with a prompt wake',async()=>{
 for(const mode of ['new','observed']){
  const f=fixture();f.record.openingSignature=null;if(mode==='new')delete f.ledger.communityDrops[f.mint];
  f.runtime.start();f.runtime.start();assert.equal(f.liveTimers().length,2);
  await f.runtime.tick({preparationOnly:true});
  assert.equal(f.liveTimers().length,2);assert.equal(f.liveTimers().filter(timer=>timer.delay===1000).length,1,mode);
  await f.runtime.tick({preparationOnly:true});assert.equal(f.liveTimers().length,2,'Repeated observations cannot duplicate timers.');
  f.runtime.stop();assert.equal(f.liveTimers().length,0);
 }
});

test('cancelled community delivery timer callbacks cannot start work or duplicate the active prompt timer',async()=>{
 const f=fixture();f.record.openingSignature=null;f.runtime.start();const cancelled=f.timers[1];
 await f.runtime.tick({preparationOnly:true});assert.equal(cancelled.active,false);
 await cancelled.callback();assert.deepEqual(f.calls,[]);assert.equal(f.liveTimers().length,2);
 const prompt=f.liveTimers().find(timer=>timer.delay===1000);prompt.active=false;const pending=prompt.callback();await flush();
 assert.deepEqual(f.calls,[0,1,2,3]);await f.runtime.tick();assert.deepEqual(f.calls,[0,1,2,3]);
 await f.runtime.tick({preparationOnly:true});
 for(let index=0;index<8;index++)await f.finish(index);
 await pending;assert.equal(f.liveTimers().length,2);assert.equal(f.liveTimers().filter(timer=>timer.delay===1000).length,1);
 f.runtime.stop();assert.equal(f.liveTimers().length,0);
});

test('community prompt delivery wake respects concurrent transport cooldown while all started leaves drain',async()=>{
 const f=fixture();f.runtime.start();const delivering=f.runtime.tick();await flush();assert.deepEqual(f.calls,[0,1,2,3]);
 f.gates.get(0).resolve(Promise.reject(Error('upstream is unavailable')));await flush();
 f.record.openingSignature=null;await f.runtime.tick({preparationOnly:true});
 for(let index=1;index<4;index++)await f.finish(index);await delivering;
 assert(f.ledger.communityDeliveryStatus.retryAfterMs>=60000);
 assert.equal(f.liveTimers().filter(timer=>timer.delay===1000).length,0);
 f.runtime.stop();assert.equal(f.liveTimers().length,0);
});
