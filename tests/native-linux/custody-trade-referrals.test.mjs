import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction,Keypair,PublicKey} from '@solana/web3.js';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {AccountLayout,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,getAccountLen,ExtensionType} from '@solana/spl-token';
import {claimReferralReward} from '../../src/features/referrals/claim-reward.js';
import {walletPayingRequest} from '../../src/features/shared/wallet-claim.js';
import {createTradeReferralQuoteProvider,recordTradeReferral} from '../../src/features/fees/trade-referrals-client.js';
import {plainTradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
import {sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {fixture,claimBank,terms,pair} from '../helpers/custody-trade-http-fixture.mjs';
test('Selected Devnet trade HTTP binds SIWS to private buy and sell quotes and seals the matching finalized fee event',async t=>{
 const f=await fixture(t),cookie=await f.login(1),other=await f.login(9),config=await f.runtime.configuration();
 assert.equal(config.enabled,true);assert.equal(config.ready,true);assert.equal(config.claimsEnabled,true);assert.equal(config.referralVault,sourceKey(4));
 assert.equal((await f.call('quote',terms)).status,401);
 assert.equal((await f.call('quote',terms,other)).status,403);
 assert.equal((await f.call('quote',terms,cookie,'https://example.org')).status,403);
 for(const invalid of [{...terms,upline:[sourceKey(9)]},{...terms,generationBinding:{}},{...terms,feeRaw:'10000001'}])
  assert.notEqual((await f.call('quote',invalid,cookie)).status,200);
 assert.equal((await fetch(f.endpoint+'custody/trade-referrals/quote',{method:'POST',body:'{}'})).status,401);
 const stale=await fetch(f.endpoint+'custody/trade-referrals/quote',{method:'POST',headers:{authorization:'Bearer '+'c'.repeat(48),'content-type':'application/json'},
  body:JSON.stringify({generationAdmission:{...f.appGeneration.publicDescriptor(),generationIdentityDigest:'0'.repeat(64)},trader:terms.trader,input:terms})});
 assert.equal(stale.status,503);
 assert.equal(Object.keys((await f.store.read()).appTradeReferralQuotes).length,0);
 const session={address:terms.trader},app={APP_CLUSTER:'devnet',captureWalletSession:()=>session,assertWalletSessionCurrent:s=>assert.equal(s,session),
  ensureReferralSession:async()=>true,serviceFeeConfig:{tradeRecipient:sourceKey(3),tradeReferrals:config,policy:{tradeBps:100}},
  apiRequest:(path,{body})=>f.call(path.split('/').pop(),body,cookie)};
 const quoteProvider=createTradeReferralQuoteProvider(app),quote=await quoteProvider(terms),sell=await quoteProvider({...terms,side:'sell'});
 assert.equal(sell.side,'sell');assert.deepEqual(quote.upline,[sourceKey(2)]);assert.equal(quote.referralRaw,'60000');
 const original=(await f.store.read()).appTradeReferralQuotes[quote.id];
 assert.match(original.referralSnapshotHash,/^[a-f0-9]{64}$/);assert.equal(original.generationBinding.generationIdentityDigest,f.generation.publicDescriptor().generationIdentityDigest);
 const {signature,transaction}=plainTradeEventFixture(f,{id:quote.id,originalQuote:original,slot:f.clock.slot+100});
 const target={quoteId:quote.id,signature};
 assert.equal((await f.call('record',target,other)).status,403);
 assert.notEqual((await f.call('record',{...target,trader:terms.trader},cookie)).status,200);
 const memo=transaction.transaction.message.instructions[0];memo.parsed+='x';
 assert.notEqual((await f.call('record',target,cookie)).status,200);memo.parsed=memo.parsed.slice(0,-1);
 assert.equal((await f.store.read()).appTradeReferralReceipts[quote.id],undefined);
 assert.equal(await recordTradeReferral(app,{tradeReferralQuoteId:quote.id,signature}),true);
 assert.equal((await f.call('record',target,cookie)).data.status,'finalized');
 const source=await f.generation.inspectSource({source:{kind:'app-trade-fee',...target}});
 assert.equal(source.native.signature,signature);
 assert.equal((await f.store.read()).appTradeReferralReceipts[quote.id].balanceDeltaVerified,true);
 for(let n=2;n<6;n++)assert.equal((await f.call('quote',terms,cookie)).status,200);
 assert.equal((await f.call('quote',terms,cookie)).status,429);
 assert.equal(Object.keys((await f.store.read()).appTradeReferralQuotes).length,6);
});
