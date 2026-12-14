import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {createCommunityDeliveryRuntime} from '../../server/community-delivery-runtime.mjs';
import {CONFIGURED_DEVNET_PROGRAM as release} from '../../configured-devnet-program.js';

const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
function fixture(){
 const app={launches:{},communityReserveReceipts:{}},ledger={communityDrops:{}};
 const f={app,ledger,primaryCalls:0,authorityCalls:0,services:[],migrations:[],prepared:[],scans:[],scheduled:[],candidates:new Map(),clock:100000};
 f.launch=(n,{funded=false,prepared=false}={})=>{
  const mint=key(n);app.launches[mint]={mint,creatorWallet:release.upgradeAuthority,onchainVerified:true,cluster:'devnet',
   communityAirdrop:{reservedTokens:30000000},pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:release.programId,initialAuthority:release.upgradeAuthority}};
  if(funded)app.communityReserveReceipts[mint]={signature:`funding-${n}`};
  if(prepared)ledger.communityDrops[mint]={mint,eligibilityMint:key(190),snapshotBasis:'pump-migration',openingSignature:'opened',manifest:{expiresAt:200,leaves:[]}};
  return mint;
 };
 f.primary=async()=>{await new Promise(resolve=>setImmediate(resolve));return{fundedMint:key(190)};};
 f.scan=async(_connection,pending)=>{f.scans.push(pending);return f.candidates;};
 f.runtime=createCommunityDeliveryRuntime({store:{read:async()=>structuredClone(app)},
  automaticRewardStore:{read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)},
  solanaCluster:'devnet',connection:{},now:()=>f.clock,logger:{error(){}},
  env:{SOLANA_CLUSTER:'devnet',FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:release.programId,FUNDED_V3_PROGRAM_DATA_SHA256:release.programDataSha256},
  v3AuthorityKeypair:()=>{f.authorityCalls++;return{publicKey:new PublicKey(release.upgradeAuthority)};},
  getPrimaryRich:async()=>{f.primaryCalls++;return f.primary();},scanPools:(...args)=>f.scan(...args),
  findMigration:async(_connection,mint,candidate)=>{f.migrations.push({mint,candidate});return`migration-${mint}`;},
  serviceFactory:options=>{f.services.push(options);return{prepare:async input=>{f.prepared.push(input);return{mint:input.mint};}};},
  deliveryFactory:()=>({open:async()=>{throw Error('upstream is unavailable');}}),
  scheduleTimeout:(callback,delay)=>{f.scheduled.push({callback,delay});return{unref(){}};}});
 return f;
}

test('community preparation screens prepared unfunded and unmigrated coins before primary RICH or service lookups',async()=>{
 const f=fixture();
 for(let i=1;i<=3;i++)f.launch(i,{funded:true,prepared:true});
 for(let i=4;i<=5;i++)f.launch(i);
 const pending=[6,7,8].map(i=>f.launch(i,{funded:true}));
 f.primary=async()=>{await new Promise(resolve=>setImmediate(resolve));throw Error('slow unavailable primary RICH');};
 await f.runtime.tick({preparationOnly:true});
 assert.equal(f.primaryCalls,0);assert.equal(f.authorityCalls,0);assert.equal(f.services.length,0);assert.equal(f.migrations.length,0);
 assert.deepEqual(f.scans,[pending]);assert.deepEqual(f.ledger.communityPreparationStatus.failures,[]);
});

test('community delivery skips unprepared launches before primary RICH or service work while preparation still discovers them',async()=>{
 const f=fixture();for(let i=1;i<=8;i++)f.launch(i,{funded:i%2===0});
 f.primary=async()=>{throw Error('Unprepared launch must not delay live delivery.');};
 await f.runtime.tick();
 assert.equal(f.primaryCalls,0);assert.equal(f.authorityCalls,0);assert.equal(f.services.length,0);assert.equal(f.migrations.length,0);
 assert.deepEqual(f.ledger.communityDeliveryStatus.failures,[]);assert.equal(f.ledger.communityDeliveryStatus.waiting,8);
 const mint=Object.values(f.app.launches).find(row=>f.app.communityReserveReceipts[row.mint]).mint;
 f.candidates.set(mint,{});f.primary=async()=>({fundedMint:key(190)});
 await f.runtime.tick({preparationOnly:true});assert.equal(f.primaryCalls,1);assert.equal(f.prepared.length,1);assert.equal(f.prepared[0].mint,mint);
});

test('a genuine community migration after eight ignored launches performs one primary RICH lookup and prepares immediately',async()=>{
 const f=fixture();
 for(let i=1;i<=8;i++)f.launch(i,{funded:true});
 const mint=f.launch(9,{funded:true});f.candidates.set(mint,{pool:'canonical-pool'});
 await f.runtime.tick({preparationOnly:true});
 assert.equal(f.primaryCalls,1);assert.equal(f.authorityCalls,1);assert.equal(f.services.length,1);
 assert.deepEqual(f.migrations,[{mint,candidate:{pool:'canonical-pool'}}]);
 assert.equal(f.prepared.length,1);assert.equal(f.prepared[0].mint,mint);
 assert.equal(f.prepared[0].fundingSignature,'funding-9');assert.equal(f.prepared[0].migrationSignature,`migration-${mint}`);
 assert.equal(f.ledger.communityPreparationStatus.prepared,1);
});

test('funded unprepared community reserves scan every five seconds while idle preparation remains twenty seconds',async()=>{
 const pending=fixture();pending.launch(1,{funded:true});await pending.runtime.tick({preparationOnly:true});pending.runtime.start();
 assert.equal(pending.ledger.communityPreparationStatus.retryAfterMs,5000);assert.equal(pending.scheduled[0].delay,5000);
 for(const kind of ['empty','unfunded','prepared','just-prepared']){
  const f=fixture();if(kind!=='empty'){const mint=f.launch(1,{funded:kind!=='unfunded',prepared:kind==='prepared'});if(kind==='just-prepared')f.candidates.set(mint,{});}
  await f.runtime.tick({preparationOnly:true});f.runtime.start();
  assert.equal(f.ledger.communityPreparationStatus.retryAfterMs,20000,kind);assert.equal(f.scheduled[0].delay,20000,kind);
 }
});

test('preparation transport failures retain shared cooldown and cannot create concurrent preparation scans',async()=>{
 const f=fixture();f.launch(1,{funded:true});const entered=deferred(),gate=deferred();let calls=0;
 f.scan=async()=>{calls++;entered.resolve();await gate.promise;throw Error('upstream is unavailable');};
 const preparing=f.runtime.tick({preparationOnly:true});await entered.promise;
 await f.runtime.tick({preparationOnly:true});assert.equal(calls,1);gate.resolve();await preparing;
 assert(f.ledger.communityPreparationStatus.retryAfterMs>=60000);f.runtime.start();assert(f.scheduled[0].delay>=60000);
 await f.runtime.tick({preparationOnly:true});await f.runtime.tick();assert.equal(calls,1,'Both modes must respect the active shared transport cooldown.');
});

test('a concurrent delivery outage cannot have its shared cooldown overwritten by a pending preparation pass',async()=>{
 const f=fixture();f.launch(1,{funded:true});f.launch(2,{funded:true,prepared:true});const entered=deferred(),gate=deferred();
 f.scan=async()=>{entered.resolve();await gate.promise;return new Map();};
 const preparing=f.runtime.tick({preparationOnly:true});await entered.promise;
 await f.runtime.tick();assert(f.ledger.communityDeliveryStatus.retryAfterMs>=60000);
 gate.resolve();await preparing;
 assert(f.ledger.communityPreparationStatus.retryAfterMs>=60000);f.runtime.start();assert(f.scheduled[0].delay>=60000);
 assert.equal(f.primaryCalls,0,'The resumed preparation pass screens all irrelevant launches even after a shared outage.');
});
