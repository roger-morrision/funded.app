import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {Transaction,Keypair,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
import {fixture,claimBank,terms,pair} from '../helpers/custody-trade-http-fixture.mjs';
import {plainTradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';

async function waitFor(probe){
 const until=Date.now()+18000;
 while(Date.now()<until){if(await probe())return;await delay(100);}
 assert.fail('Resident worker did not reach the expected state');
}

test('Primary resident recovers a lost trade hint and closes an abandoned quote only with retained finalized history',async t=>{
 const f=await fixture(t),session=await f.login(1);
 const paid=(await f.call('quote',terms,session)).data,abandoned=(await f.call('quote',terms,session)).data;
 const quote=(await f.store.read()).appTradeReferralQuotes[paid.id];
 const event=plainTradeEventFixture(f,{originalQuote:quote,id:paid.id,slot:f.clock.slot+10});
 const {signature,transaction}=event,cutoff=Math.ceil(Date.parse(abandoned.expiresAt)/1000)+1;
 const memoProgram='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
 let floor=quote.nativePreparationSlot+1,pages=0,archiveChecks=0,rawReads=0,parsedReads=0,incomplete=true;
 const parsed=f.connection.getParsedTransaction;
 f.connection.getParsedTransaction=async(...args)=>{
  const tx=await parsed(...args);
  parsedReads++;return incomplete?{...tx,slot:tx.slot-1}:tx;
 };
 f.connection.getSlot=async()=>f.clock.slot;
 f.connection.getBlockTime=async()=>cutoff;
 f.connection.getFirstAvailableBlock=async()=>{archiveChecks++;return floor;};
 f.connection.getSignaturesForAddress=async(key,options,commitment)=>{
  pages++;assert.equal(String(key),terms.trader);assert.equal(options.limit,50);assert.equal(commitment,'finalized');
  return [{signature,slot:transaction.slot,blockTime:transaction.blockTime,err:null,confirmationStatus:'finalized'}];
 };
 f.connection.getTransaction=async sig=>{
  rawReads++;assert.equal(sig,signature);
  return {...transaction,meta:{...transaction.meta,preBalances:[...transaction.meta.preBalances,0,0],postBalances:[...transaction.meta.postBalances,0,0]},
   transaction:{signatures:[signature],message:{accountKeys:[...transaction.transaction.message.accountKeys.map(key=>key.pubkey),new PublicKey(memoProgram),PUMP_AMM_PROGRAM_ID],
   instructions:[{programIdIndex:transaction.transaction.message.accountKeys.length,data:bs58.encode(Buffer.from('app-trade-referrals:'+paid.id))}]}}};
 };
 f.connection.sendRawTransaction=async()=>assert.fail('Backfill cannot transport a transaction');
 await assert.rejects(f.app.query('SELECT quote_id FROM funded_private.trade_referral_scans'),/permission/i);
 await assert.rejects(f.app.query('UPDATE funded_private.trade_referral_scans SET payload=payload'),/permission/i);
 await f.appStore.update(state=>{state.appTradeReferralScans[abandoned.id]={status:'complete'};});
 assert.equal((await f.store.read()).appTradeReferralScans[abandoned.id],undefined);
 await assert.rejects(f.store.update(state=>{state.appTradeReferralScans[abandoned.id]={status:'complete'};}),/private trade scan/i);
 await f.runtime.tick();assert.equal(pages,0);
 f.service.start();
 await waitFor(()=>archiveChecks>0);
 assert.notEqual((await f.store.read()).appTradeReferralScans[abandoned.id]?.status,'complete');
 floor=quote.nativePreparationSlot;
 await waitFor(()=>parsedReads>=2);
 assert.notEqual((await f.store.read()).appTradeReferralScans[paid.id]?.status,'complete');
 incomplete=false;
 await waitFor(async()=>{const state=await f.store.read();return state.appTradeReferralReceipts[paid.id]?.finalized&&state.appTradeReferralScans[abandoned.id]?.status==='complete';});
 const state=await f.store.read(),receipt=state.appTradeReferralReceipts[paid.id];
 assert.equal(receipt.balanceDeltaVerified,true);assert.equal(receipt.signature,signature);
 assert.deepEqual(receipt.quote,quote);
 assert.equal((await f.generation.inspectSource({source:{kind:'app-trade-fee',quoteId:paid.id,signature}})).native.signature,signature);
 assert.equal(state.appTradeReferralReceipts[abandoned.id],undefined);assert(rawReads>=2);
 await assert.rejects(f.writer.query('UPDATE funded_private.trade_referral_scans SET payload=payload WHERE quote_id=$1',[abandoned.id]),/completed evidence/i);
 f.service.stop();await f.service.drain();
});

test('Authenticated claim listing alone reconciles the original once exact native credit is finalized',async t=>{
 const f=await fixture(t),trader=await f.login(1),recipient=await f.login(2),other=await f.login(9),wallet=sourceKey(2);
 const {id}=(await f.call('quote',terms,trader)).data,quote=(await f.store.read()).appTradeReferralQuotes[id];
 const event=plainTradeEventFixture(f,{id,originalQuote:quote,slot:f.clock.slot+100});
 assert.equal((await f.call('record',{quoteId:id,signature:event.signature},trader)).status,200);
 claimBank(f);const path='claims/'+id+'/1',approval=(await f.call(path,{},recipient)).data;
 const signed=Transaction.from(Buffer.from(approval.transaction,'base64'));signed.partialSign(Keypair.fromSecretKey(pair(2).secretKey));
 let wire,sends=0;f.connection.sendRawTransaction=async bytes=>{sends++;wire=decodeCustodyWire(Buffer.from(bytes).toString('base64'));return wire.signatures[0].signature;};
 const reply=await f.call(path,{walletSignedTransaction:signed.serialize({requireAllSignatures:false}).toString('base64')},recipient);
 assert.equal(reply.data.status,'verification-pending');assert.equal(sends,1);
 const retained=async()=>(await f.writer.query("SELECT reservation_id,payload->'signerInvocations' AS invocations,payload#>>'{original,wireHash}' AS wire_hash,payload->'transport' AS transport FROM funded_private.custody_reservations")).rows;
 const before=await retained();assert.equal(before.length,1);assert.equal(before[0].invocations.length,1);
 const list=(session=recipient)=>f.call('claims?wallet='+wallet,undefined,session,origin,'GET');
 assert.equal((await list(other)).status,403);
 assert.equal((await list()).data.claims[0].status,'verification-pending');
 const signature=wire.signatures[0].signature,slot=f.clock.slot+1,keys=wire.transaction.message.staticAccountKeys.map(String),preBalances=keys.map(()=>4000000000),postBalances=[...preBalances];
 postBalances[0]+=49999;postBalances[1]-=60000;
 f.transactions.set(signature,{slot,blockTime:event.transaction.blockTime+1,transaction:{message:wire.transaction.message,signatures:wire.signatures.map(s=>s.signature)},meta:{err:null,fee:10000,preBalances,postBalances,preTokenBalances:[],postTokenBalances:[],loadedAddresses:{writable:[],readonly:[]}}});
 f.clock.slot=slot+10;
 assert.equal((await list()).data.claims[0].status,'verification-pending');
 postBalances[0]++;
 for(let n=0;n<2;n++){
  const result=await list();assert.equal(result.status,200);
  const claim=result.data.claims[0];assert.equal(claim.status,'paid');assert.equal(claim.signature,signature);assert.equal(claim.balanceDeltaVerified,true);
 }
 assert.equal(sends,1);assert.deepEqual(await retained(),before);
});

test('Only private complete quote-window coverage releases the selected trader pending-quote cap',async t=>{
 const f=await fixture(t),base=Date.now()-300000;let now=base;
 t.mock.method(Date,'now',()=>now);
 const quotes=[];
 for(let i=0;i<20;i++){
  now=base+i*11000;
  quotes.push(await f.generation.prepareTradeFeeQuote(terms));
 }
 now+=61000;
 await assert.rejects(f.generation.prepareTradeFeeQuote(terms),error=>error.status===429);
 await f.appStore.update(state=>{for(const quote of quotes)state.appTradeReferralScans[quote.id]={status:'complete'};});
 await assert.rejects(f.generation.prepareTradeFeeQuote(terms),error=>error.status===429);
 const first=quotes[0];f.clock.slot+=10;
 f.connection.getFirstAvailableBlock=async()=>first.nativePreparationSlot;
 f.connection.getBlockTime=async()=>Math.ceil(Date.parse(quotes.at(-1).expiresAt)/1000)+1;
 let pages=0;
 f.connection.getSignaturesForAddress=async(trader,options,commitment)=>{
  assert.equal(String(trader),terms.trader);assert.equal(options.limit,50);assert.equal(commitment,'finalized');pages++;return [];
 };
 f.service.start();
 for(let n=0;n<120;n++){
  if(Object.values((await f.store.read()).appTradeReferralScans).some(scan=>scan.status==='complete'))break;
  await delay(50);
 }
 assert((await f.generation.prepareTradeFeeQuote(terms)).id);
 f.service.stop();await f.service.drain();
 assert(pages>=1&&pages<=4);
});
