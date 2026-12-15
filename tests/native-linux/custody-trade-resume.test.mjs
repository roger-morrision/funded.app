import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {fixture,terms,claimBank,pair} from '../helpers/custody-trade-http-fixture.mjs';
import {plainTradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {fundedTradeLevel,tradeClaimRequest} from '../../server/custody-native-trade-referral.mjs';
import {verifyCustodyNativeQuote,decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {bindCustodyResidentRole} from '../../server/custody-resident-role.mjs';
import {verifyCustodyResidentPolicy} from '../../server/custody-resident-policy.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';

async function reserveWithoutExecution(t){
 const f=await fixture(t),trader=await f.login(1),owner=await f.login(2),other=await f.login(9),wallet=sourceKey(2);
 const {id}=(await f.call('quote',terms,trader)).data,quote=(await f.store.read()).appTradeReferralQuotes[id];
 const event=plainTradeEventFixture(f,{id,originalQuote:quote,slot:f.clock.slot+100});
 assert.equal((await f.call('record',{quoteId:id,signature:event.signature},trader)).status,200);
 claimBank(f);
 const path='claims/'+id+'/1',list=async()=>f.call('claims?wallet='+wallet,undefined,owner,origin,'GET');
 const approval=(await f.call(path,{},owner)).data,tx=Transaction.from(Buffer.from(approval.transaction,'base64'));
 tx.partialSign(Keypair.fromSecretKey(pair(2).secretKey));
 const encoded=tx.serialize({requireAllSignatures:false}).toString('base64'),expected=decodeCustodyWire(encoded);
 const signature=expected.signatures[0].signature,wrong=bs58.encode(new Uint8Array(64).fill(11));
 assert.equal((await f.call(path,{resumeSignature:signature},owner)).status,503);
 const {generation,store}=f,{facts}=await fundedTradeLevel({generation,store,quoteId:id,level:1,wallet});
 const request=tradeClaimRequest(generation,facts,encoded),verified=await verifyCustodyNativeQuote({generation,store,request});
 assert(verified);
 const journal=createCustodyReservationJournal({generation,store});
 let idHeld;
 try{idHeld=(await journal.reserve({request,quote:verified})).row.reservationId;}finally{journal.stop();await journal.drain();}
 return {f,owner,other,wallet,path,list,signature,wrong,encoded,tx,expected,idHeld,event,request};
}
test('Interrupted trade reservation resumes only by explicit recipient POST for its live original wallet signature',async t=>{
 const {f,owner,other,wallet,path,list,signature,wrong,encoded,tx,expected,idHeld,event}=await reserveWithoutExecution(t);
 let sends=0,valid=true,sent;
 f.connection.getLatestBlockhashAndContext=async()=>assert.fail('The existing approval must keep its blockhash');
 f.connection.isBlockhashValid=async blockhash=>{assert.equal(blockhash,tx.recentBlockhash);return {context:{slot:f.clock.slot+1},value:valid};};
 f.connection.sendRawTransaction=async bytes=>{
  sends++;sent=decodeCustodyWire(Buffer.from(bytes).toString('base64'));
  assert.equal(sent.messageHash,expected.messageHash);assert.deepEqual(sent.signatures[0],expected.signatures[0]);return signature;
 };
 const current=async()=>(await f.writer.query("SELECT reservation_id,revision,payload->'signerInvocations' AS invocations,payload#>>'{original,signature}' AS signature FROM funded_private.custody_reservations")).rows;
 const before=await current();assert.equal(before.length,1);assert.equal(before[0].reservation_id,idHeld);
 const ready=(await list()).data.claims[0];
 assert.equal(ready.status,'resume-ready');assert.equal(ready.signature,signature);assert.equal(ready.transaction,undefined);
 assert.equal((await f.call('claims?wallet='+wallet,undefined,other,origin,'GET')).status,403);
 assert.equal((await f.call(path,{},owner)).data.status,'verification-pending');
 assert.equal((await f.call(path,{resumeSignature:signature},other)).status,403);
 assert.equal((await f.call(path,{resumeSignature:wrong},owner)).status,503);
 assert.equal((await f.call(path,{resumeSignature:signature,walletSignedTransaction:encoded},owner)).status,400);
 valid=false;
 assert.equal((await list()).data.claims[0].status,'verification-pending');
 assert.equal((await f.call(path,{resumeSignature:signature},owner)).data.status,'verification-pending');
 assert.deepEqual(await current(),before);assert.equal(sends,0);
 valid=true;
 const resume=()=>f.call(path,{resumeSignature:signature},owner);
 for(const result of await Promise.all([resume(),resume()])){
  assert.equal(result.data.status,'verification-pending');assert.equal(result.data.signature,signature);
 }
 assert.equal((await list()).data.claims[0].status,'verification-pending');
 const slot=f.clock.slot+1,preBalances=sent.transaction.message.staticAccountKeys.map(()=>4000000000),postBalances=[...preBalances];
 postBalances[0]+=50000;postBalances[1]-=60000;
 f.transactions.set(signature,{slot,blockTime:event.transaction.blockTime+1,transaction:{message:sent.transaction.message,signatures:sent.signatures.map(s=>s.signature)},
  meta:{err:null,fee:10000,preBalances,postBalances,preTokenBalances:[],postTokenBalances:[],loadedAddresses:{writable:[],readonly:[]}}});
 f.clock.slot=slot+10;
 assert.equal((await list()).data.claims[0].status,'paid');
 const replay=(await resume()).data;assert.equal(replay.status,'finalized');assert.equal(replay.signature,signature);
 const rows=await current();assert.equal(rows.length,1);
 const [row]=rows;assert.equal(row.reservation_id,idHeld);assert.equal(row.signature,signature);
 assert.equal(row.invocations.length,1);assert.equal(sends,1);
});

test('An interrupted signer invocation without its archived contribution stays pending on list and resume',async t=>{
 const {f,owner,path,list,signature,idHeld,request}=await reserveWithoutExecution(t);
 const {generation,store}=f,scope={genesisHash:request.genesisHash,authority:request.authority,reservationId:idHeld};
 const publicKey=sourceKey(4),binding=await bindCustodyResidentRole({resident:f.custodyOwner,signerPublicKey:publicKey});
 const policy=await verifyCustodyResidentPolicy({binding,...scope});assert(policy);
 const journal=createCustodyReservationJournal({generation,store});
 try{
  const begun=await journal.beginSignerInvocation({...scope,publicKey,policy});assert(begun.invocation);
  let sends=0;f.connection.sendRawTransaction=async()=>{sends++;throw Error('Unarchived invocation');};
  assert.equal((await list()).data.claims[0].status,'verification-pending');
  assert.equal((await f.call(path,{resumeSignature:signature},owner)).data.status,'verification-pending');
  assert.deepEqual(await journal.readOriginal(scope),begun.row);assert.equal(sends,0);
 }finally{journal.stop();await journal.drain();}
});
