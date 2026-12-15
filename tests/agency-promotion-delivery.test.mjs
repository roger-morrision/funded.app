import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {runAgencyPromotion} from '../server/agency-promotion-executor.mjs';

function fixture(){
  const address=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);
  const mint=address(91),programId=address(92),authority={publicKey:Keypair.fromSeed(new Uint8Array(32).fill(93)).publicKey};
  const at=Date.parse('2026-12-15T02:00:00Z'),key=`agency:${mint}:0:0`,approvedHash='a'.repeat(64),text='Exact saved promotion';
  const event={id:key,kind:'agency_promotion',cluster:'devnet',occurredAt:new Date(at-10000).toISOString(),text};
  const row={key,mint,programId,approvedHash,sequence:0,amount:'10000000',recipient:address(94),event,eventHash:allocationAuditHash(event),status:'queued',createdAt:event.occurredAt};
  const state={v3AgencyPromotions:{[key]:row}},effects={billing:0,enqueues:0};
  const delivery={verified:true,id:'12345',authorId:'67890',text,createdAt:new Date(at-5000).toISOString()};
  const context={verified:true,cluster:'devnet',programDataSha256:approvedHash,policy:{selectedMask:1,promotionSequence:0,promotionRecipient:row.recipient,lastPromotionAt:0n},agentRemaining:[row.amount],promotionRecipientReady:true,launch:{creatorWallet:address(95),pumpFeeRoute:{initialAuthority:String(authority.publicKey),protocolSplit:{agencyPercent:10}}}};
  const args={store:{read:async()=>structuredClone(state),update:async fn=>fn(state)},outbox:{get:async()=>({event,status:'posted',result:{id:'12345'}}),enqueue:async()=>{effects.enqueues++;assert.fail('Saved post must not enqueue again.');}},connection:{},mint,programId,approvedHash,authority,now:()=>at,readContext:async()=>context,publisher:{verifyPost:async()=>delivery},journal:async()=>{effects.billing++;return{status:'verification-pending',signature:'retained-original'};}};
  return{args,delivery,effects,state,at};
}

test('promotion delivery must match the saved provider post and immutable text before billing',async()=>{
  for(const change of [{id:'54321'},{text:'Different content'},{createdAt:'2026-12-14T00:00:00Z'},{createdAt:'2026-12-16T00:00:00Z'}]){
    const f=fixture();Object.assign(f.delivery,change);
    await assert.rejects(runAgencyPromotion(f.args),/delivery|post|timestamp/i);
    assert.equal(f.effects.billing,0);assert.equal(f.effects.enqueues,0);
  }
});

test('promotion delivery recovery keeps its saved post across an uncertain billing original',async()=>{
  const f=fixture(),original=structuredClone(f.state);
  for(let n=0;n<2;n++){
    const result=await runAgencyPromotion(f.args);
    assert.equal(result.signature,'retained-original');assert.equal(result.eventId,Object.keys(f.state.v3AgencyPromotions)[0]);
  }
  assert.deepEqual(f.state,original);assert.equal(f.effects.enqueues,0);
  f.delivery.id='99999';await assert.rejects(runAgencyPromotion(f.args));
  assert.equal(f.effects.billing,2);assert.deepEqual(f.state,original);
});

test('promotion delivery accepts provider second precision within the saved queue second only',async()=>{
  const f=fixture(),row=Object.values(f.state.v3AgencyPromotions)[0];
  row.createdAt='2026-12-15T01:59:55.789Z';f.delivery.createdAt='2026-12-15T01:59:55.000Z';
  assert.equal((await runAgencyPromotion(f.args)).signature,'retained-original');
  f.delivery.createdAt='2026-12-15T01:59:54.999Z';
  await assert.rejects(runAgencyPromotion(f.args),/timestamp|delivery/i);
  assert.equal(f.effects.billing,1);
});
