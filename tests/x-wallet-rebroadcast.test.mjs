import test from 'node:test';
import assert from 'node:assert/strict';
import {awaitXOriginalLanding,rebroadcastXOriginal} from '../server/x-wallet-rebroadcast.mjs';

const attempt={signature:'sig1',blockhash:'hash1',transportIntent:true,transactionBase64:Buffer.from('wire').toString('base64')};
function fakeConnection({statuses=[],valid=true}={}){
  const sent=[];let n=0;
  return{sent,
    async getSignatureStatuses(){return{value:[statuses[Math.min(n++,statuses.length-1)]??null]};},
    async isBlockhashValid(){return{value:typeof valid==='function'?valid():valid};},
    async sendRawTransaction(bytes,options){sent.push({bytes:Buffer.from(bytes).toString(),options});return attempt.signature;}};
}
const clock=()=>{let t=0;return{now:()=>t,sleep:async ms=>{t+=ms;}};};

test('re-sends the exact archived wire while the original is unseen and its blockhash is valid',async()=>{
  const connection=fakeConnection();let guarded=0;
  assert.equal(await rebroadcastXOriginal({connection,attempt,guard:async()=>{guarded++;}}),true);
  assert.deepEqual(connection.sent,[{bytes:'wire',options:{skipPreflight:true,maxRetries:0}}]);
  assert.equal(guarded,1);
});

test('never re-sends a seen, expired, unauthorized-transport or guard-refused original',async()=>{
  const seen=fakeConnection({statuses:[{confirmationStatus:'confirmed',err:null}]});
  assert.equal(await rebroadcastXOriginal({connection:seen,attempt,guard:async()=>{}}),false);
  const expired=fakeConnection({valid:false});
  assert.equal(await rebroadcastXOriginal({connection:expired,attempt,guard:async()=>{}}),false);
  const noIntent=fakeConnection();
  assert.equal(await rebroadcastXOriginal({connection:noIntent,attempt:{...attempt,transportIntent:false},guard:async()=>{}}),false);
  const refused=fakeConnection();
  await assert.rejects(rebroadcastXOriginal({connection:refused,attempt,guard:async()=>{throw Error('revoked');}}),/revoked/);
  for(const c of [seen,expired,noIntent,refused])assert.equal(c.sent.length,0);
});

test('waits for finality, re-sending only while the original is unseen',async()=>{
  // Each round observes once, and a re-send observes again before sending.
  const connection=fakeConnection({statuses:[null,null,null,null,{confirmationStatus:'confirmed',err:null},{confirmationStatus:'finalized',err:null}]});
  await awaitXOriginalLanding({connection,attempt,guard:async()=>{},...clock()});
  assert.equal(connection.sent.length,2);
});

test('stops at blockhash expiry and does not re-send when resend is off',async()=>{
  let checks=0;
  const expiring=fakeConnection({valid:()=>++checks<2});
  await awaitXOriginalLanding({connection:expiring,attempt,guard:async()=>{},...clock()});
  assert.equal(expiring.sent.length,1);
  const quiet=fakeConnection();
  await awaitXOriginalLanding({connection:quiet,attempt,guard:async()=>{},resend:false,timeoutMs:10_000,...clock()});
  assert.equal(quiet.sent.length,0);
});
