import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
async function run(mode){
  const mint=key(1),programId=key(2),authority={publicKey:new PublicKey(key(3))};let clock=100000,pays=0;
  let releasePay,enteredPay;const payGate=new Promise(resolve=>{releasePay=resolve;}),payEntered=new Promise(resolve=>{enteredPay=resolve;});
  const record={mint,snapshotBasis:'pump-migration',eligibilityMint:key(4),openingSignature:mode.startsWith('opening')?null:'opened',
    manifest:{root:'root',expiresAt:mode==='expired'?99:200,leaves:Array.from({length:26},(_,index)=>({index,recipient:key(index+10),amount:'1'}))}};
  const ledger={communityDrops:{[mint]:record}},app={launches:{[mint]:{mint,onchainVerified:true,cluster:'devnet',communityAirdrop:{reservedTokens:1},
    pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:String(authority.publicKey)}}}};
  if(mode==='idle')app.communityExecutions=Object.fromEntries(record.manifest.leaves.map(leaf=>[`community:${mint}:${leaf.recipient}`,{signature:`paid-${leaf.index}`,status:'finalized',proof:{signature:`paid-${leaf.index}`,finalized:true,balanceDeltaVerified:true,slot:100}}]));
  if(mode==='opening-retry')app.communityExecutions={[`community:${mint}:open`]:{signature:'new-opening',status:'verification-pending'}};
  const worker=createCommunityDeliveryRuntime({store:{read:async()=>app},automaticRewardStore:{read:async()=>ledger,transaction:async change=>change(ledger)},
    solanaCluster:'devnet',connection:{},v3AuthorityKeypair:()=>authority,now:()=>clock,logger:{error:()=>{}},
    scanPools:async()=>{if(mode==='concurrent-outage')throw Error('upstream is unavailable');return new Map();},
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    serviceFactory:()=>({prepared:async()=>record}),deliveryFactory:()=>({
      open:async()=>{if(['opening-pending','opening-retry'].includes(mode))return{status:'verification-pending',signature:'new-opening'};
        if(mode==='opening-opened'){record.openingSignature='new-opening';return{status:'opened'};}return{status:'opened'};},
      pay:async()=>{pays++;if(mode==='outage'||mode==='paid-then-outage'&&pays===2)throw Error('upstream is unavailable');
        if(mode==='concurrent-outage'&&pays===1){enteredPay();await payGate;}
        if(mode==='cross-expiry')clock=201000;
        return{status:['paid','cross-expiry','paid-then-outage','concurrent-outage'].includes(mode)?'finalized':mode==='submitted'?'verification-pending':'unavailable',signature:'new-payment'};}})});
  if(mode==='concurrent-outage'){
    const delivering=worker.tick();await payEntered;
    await worker.tick({preparationOnly:true});releasePay();await delivering;
  }else await worker.tick();
  return{status:ledger.communityDeliveryStatus,pays};
}
test('productive active delivery pages keep the eight-leaf cap and continue after one second',async()=>{
  for(const mode of ['paid','submitted','opening-pending','opening-opened','unsigned-waiting']){
    const r=await run(mode);assert.equal(r.status.retryAfterMs,1000,mode);assert(r.pays<=8);
  }
});
test('idle and expired drops keep the normal twenty-second delivery interval',async()=>{
  for(const mode of ['idle','expired','cross-expiry','opening-retry'])assert.equal((await run(mode)).status.retryAfterMs,20000,mode);
});
test('a transport outage overrides productive cadence with the shared RPC cooldown',async()=>{
  for(const mode of ['outage','paid-then-outage']){const r=await run(mode);assert(r.status.retryAfterMs>=60000);assert.equal(r.pays,4,'Only the four already-started tasks may observe the outage');}
});
test('a concurrent preparation outage cannot have its cooldown overwritten by delivery progress',async()=>{
  assert((await run('concurrent-outage')).status.retryAfterMs>=60000);
});
