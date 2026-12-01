import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createCommunityDeliveryRuntime} from '../server/community-delivery-runtime.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
function fixture({pending=false,activeCount=2}={}){
  const authority={publicKey:new PublicKey(key(1))},programId=key(2),old=key(3),fresh=key(4),urgent=key(5),calls=[];
  const record=(mint,expiresAt,count)=>({mint,authority:String(authority.publicKey),programId,snapshotBasis:'pump-migration',
    eligibilityMint:key(6),openingSignature:`opening-${mint}`,manifest:{root:'root',expiresAt,
      leaves:Array.from({length:count},(_,index)=>({index,recipient:key(index+20),amount:'100'}))}});
  const ledger={communityDrops:{[old]:record(old,99,26),[fresh]:record(fresh,300,activeCount),[urgent]:record(urgent,200,activeCount)}};
  const app={communityExecutions:{},launches:Object.fromEntries([old,fresh,urgent].map(mint=>[mint,{mint,cluster:'devnet',onchainVerified:true,
    communityAirdrop:{reservedTokens:1},pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,initialAuthority:String(authority.publicKey)}}]))};
  if(pending)app.communityExecutions[`community:${old}:${ledger.communityDrops[old].manifest.leaves[2].recipient}`]={signature:'saved-signature',status:'verification-pending'};
  const worker=createCommunityDeliveryRuntime({store:{read:async()=>structuredClone(app)},
    automaticRewardStore:{read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)},solanaCluster:'devnet',connection:{},
    env:{FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    v3AuthorityKeypair:()=>authority,now:()=>100000,serviceFactory:()=>({prepared:async mint=>ledger.communityDrops[mint]}),
    deliveryFactory:()=>({open:async record=>{calls.push(['open',record.mint]);return{status:'opened'};},
      pay:async(record,leaf)=>{calls.push(['pay',record.mint,leaf.index]);return{status:record.mint===old?'reconciliation-pending':'finalized'};}})});
  return{worker,calls,ledger,old,fresh,urgent,app};
}
test('26 expired never-signed leaves do not consume delivery proof RPCs ahead of active drops',async()=>{
  const f=fixture();await f.worker.tick();
  assert.equal(f.calls.filter(c=>c[0]==='pay'&&c[1]===f.old).length,0);
  assert.equal(f.calls.filter(c=>c[1]===f.old).length,0,'terminal old drop needs no opening proof either');
  assert.equal(f.calls[0][1],f.urgent,'earliest active immutable deadline runs first');
  assert.equal(f.calls.filter(c=>c[0]==='pay').length,4);
});
test('expired signed recipient attempts still reconcile after active deadlines are served',async()=>{
  const f=fixture({pending:true});await f.worker.tick();
  assert.deepEqual(f.calls.filter(c=>c[0]==='pay'&&c[1]===f.old),[['pay',f.old,2]]);
  assert.equal(f.calls[0][1],f.urgent);
  assert.equal(f.ledger.communityDeliveryStatus.failures.length,0);
});

test('expired reconciliation waits for bounded active pages and resumes once they finish',async()=>{
  const f=fixture({pending:true,activeCount:26});
  await f.worker.tick();
  assert.equal(f.calls.filter(c=>c[1]===f.old).length,0,'expired work cannot delay the next active page');
  assert.equal(f.calls.filter(c=>c[0]==='pay').length,16,'eight leaves per active launch remain the limit');
  await f.worker.tick();await f.worker.tick();await f.worker.tick();
  assert.deepEqual(f.calls.filter(c=>c[0]==='pay'&&c[1]===f.old),[['pay',f.old,2]],'saved signed attempt eventually reconciles unchanged');
});
