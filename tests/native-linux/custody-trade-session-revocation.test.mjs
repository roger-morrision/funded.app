import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {Keypair,Transaction} from '@solana/web3.js';
import {fixture,terms,pair,claimBank} from '../helpers/custody-trade-http-fixture.mjs';
import {plainTradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';

test('Revoking SIWS during a signed trade claim upload prevents private dispatch',async t=>{
 const reading=Promise.withResolvers();let observe=false;
 const f=await fixture(t,{onReadBody:()=>{if(observe)reading.resolve();}}),trader=await f.login(1),owner=await f.login(2);
 const {id}=(await f.call('quote',terms,trader)).data,quote=(await f.store.read()).appTradeReferralQuotes[id];
 const event=plainTradeEventFixture(f,{id,originalQuote:quote,slot:f.clock.slot+100});
 assert.equal((await f.call('record',{quoteId:id,signature:event.signature},trader)).status,200);
 claimBank(f);
 const path='claims/'+id+'/1',approval=(await f.call(path,{},owner)).data;
 const tx=Transaction.from(Buffer.from(approval.transaction,'base64'));tx.partialSign(Keypair.fromSecretKey(pair(2).secretKey));
 const signed=JSON.stringify({walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 const count=()=>f.calls.filter(url=>url==='/custody/trade-referrals/claim').length,before=count();
 let sends=0;f.connection.sendRawTransaction=async()=>{sends++;throw Error('Unexpected transport');};
 observe=true;
 const response=Promise.withResolvers();
 const upload=request(f.publicUrl+'/api/trade-referrals/'+path,{method:'POST',headers:{origin,'content-type':'application/json',
  'content-length':Buffer.byteLength(signed),cookie:'funded_referral_session='+owner}},res=>{res.resume();res.once('end',()=>response.resolve(res.statusCode));});
 upload.on('error',response.reject);t.after(()=>upload.destroy());
 upload.write(signed.slice(0,-1));
 await reading.promise;
 await f.auth.revoke(owner);
 upload.end(signed.slice(-1));
 const status=await response.promise;
 assert.equal(count(),before,'Revocation must stop dispatch to the private claim handler');
 assert.equal(status,401);assert.equal(sends,0);
 assert.equal((await f.writer.query('SELECT count(*)::int AS n FROM funded_private.custody_reservations')).rows[0].n,0);
});
