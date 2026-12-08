import test from 'node:test';
import assert from 'node:assert/strict';
import {agencyBuybackReceipt} from '../src/features/marketing/agency-buyback-receipt.js';
const mint='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64',signature='2'.repeat(88);
const data={status:'deployment-verified',active:true,verification:{scope:'reviewed-devnet-program-and-fresh-worker',
 programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',approvedHash:'a'.repeat(64),build:'b'.repeat(40)},
 historyStatus:'worker-recorded-finalized',history:[{mint,agent:1,signature,slot:123,status:'worker-recorded-finalized',ownCoinBurnVerified:true,finalizedAt:'2026-12-08T06:00:00Z'}]};
test('agency buyback links bind the selected coin and agent to verified burn receipts',()=>{
 assert.equal(agencyBuybackReceipt(data,mint,'buyback-100k')?.signature,signature);
 for(const [key,value] of [['mint','other'],['agent',2],['status','pending'],['ownCoinBurnVerified',false],['signature','javascript:bad'],['slot',0]]){
  assert.equal(agencyBuybackReceipt({...data,history:[{...data.history[0],[key]:value}]},mint,'buyback-100k'),null);
 }
 assert.equal(agencyBuybackReceipt(data,mint,'x-promotion'),null);
 assert.equal(agencyBuybackReceipt({...data,verification:null},mint,'buyback-100k'),null);
 assert.equal(agencyBuybackReceipt({...data,historyStatus:'unavailable'},mint,'buyback-100k'),null);
});
