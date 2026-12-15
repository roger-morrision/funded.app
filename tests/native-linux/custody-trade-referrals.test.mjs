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
test('Wallet-paid Devnet referral claim spends one sealed level once and verifies exact net credit before replay',async t=>{
 const f=await fixture(t),trader=await f.login(1),recipient=await f.login(2),other=await f.login(9);
 const quote=(await f.call('quote',terms,trader)).data;
 const original=(await f.store.read()).appTradeReferralQuotes[quote.id];
 const event=plainTradeEventFixture(f,{id:quote.id,originalQuote:original,slot:f.clock.slot+100});
 const path='claims/'+quote.id+'/1',wallet=sourceKey(2);
 assert.notEqual((await f.call(path,{},recipient)).status,200);
 assert.equal((await f.call('record',{quoteId:quote.id,signature:event.signature},trader)).status,200);
 claimBank(f);
 const list=async()=>f.call('claims?wallet='+wallet,undefined,recipient,origin,'GET');
 assert.equal((await list()).data.claims[0].status,'claimable');
 assert.equal((await f.call(path,{},other)).status,403);
 assert.notEqual((await f.call(path,{recipient:sourceKey(9),amountRaw:'1'},recipient)).status,200);
 const approval=(await f.call(path,{},recipient)).data;
 assert.equal(approval.status,'awaiting-wallet-signature');assert.equal(approval.amountLamports,'60000');
 const tx=Transaction.from(Buffer.from(approval.transaction,'base64')),sign=transaction=>{
  transaction.partialSign(Keypair.fromSecretKey(pair(2).secretKey));
  return transaction.serialize({requireAllSignatures:false}).toString('base64');
 };
 assert.equal(String(tx.feePayer),wallet);
 const changed=Transaction.from(Buffer.from(approval.transaction,'base64'));changed.instructions[0].keys[1].pubkey=new PublicKey(sourceKey(9));
 assert.notEqual((await f.call(path,{walletSignedTransaction:sign(changed)},recipient)).status,200);
 const signed=sign(tx),body={walletSignedTransaction:signed};let sends=0,wire;
 f.connection.sendRawTransaction=async(bytes,options)=>{
  assert.equal(++sends,1);assert.equal(options.maxRetries,0);
  wire=decodeCustodyWire(Buffer.from(bytes).toString('base64'));
  assert.deepEqual(wire.requiredSigners,[wallet,sourceKey(4)]);assert.equal(wire.signatures.length,2);
  assert.equal(wire.messageHash,decodeCustodyWire(signed).messageHash);throw Error('Lost acknowledgement.');
 };
 let prompts=0,switched=false;const outbox=new Map();
 const session={address:wallet,provider:{signTransaction:async transaction=>{prompts++;sign(transaction);switched=true;return transaction;}}};
 const app={EXPLORE_CLUSTER:'devnet',tradeClaimApprovalStorage:{getItem:key=>outbox.get(key)??null,setItem:(key,value)=>outbox.set(key,value),removeItem:key=>outbox.delete(key)},
  getSolana:async()=>({Transaction}),assertWalletSessionCurrent:s=>{assert.equal(s,session);if(switched)throw Error('Wallet switched');},
  getTradePreviewConnection:async()=>({getBlockHeight:async()=>1050,isBlockhashValid:async()=>({value:true}),getLatestBlockhash:async()=>assert.fail('No blockhash refresh')}),
  base64ToBytes:s=>Buffer.from(s,'base64'),bytesToBase64:b=>Buffer.from(b).toString('base64')};
 const request=walletPayingRequest(app,session,(url,options)=>{assert.equal(url,'/api/trade-referrals/'+path);return f.call(path,options.body,recipient);});
 const claim=(await list()).data.claims[0];
 await assert.rejects(claimReferralReward({session,claim,request,assertCurrent:app.assertWalletSessionCurrent,ensureSession:async()=>true}),/Wallet switched/);
 assert.equal(outbox.size,1,'late wallet partial retained before session check');assert.equal(sends,0);assert.equal(prompts,1);
 switched=false;
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:sourceKey(75),lastValidBlockHeight:2001}});
 const resumed=walletPayingRequest({...app},session,(url,options)=>f.call(path,options.body,recipient));
 const pending=await claimReferralReward({session,claim,request:resumed,assertCurrent:app.assertWalletSessionCurrent,ensureSession:async()=>true});
 assert.equal(pending.status,'verification-pending');assert.equal(sends,1);assert.equal(prompts,1);
 assert.equal((await f.call(path,body,recipient)).data.status,'verification-pending');assert.equal(sends,1);
 const signature=wire.signatures[0].signature,slot=f.clock.slot+10,keys=wire.transaction.message.staticAccountKeys.map(String),preBalances=keys.map(()=>4000000000),postBalances=[...preBalances];
 postBalances[0]+=49999;postBalances[1]-=60000;
 f.transactions.set(signature,{slot,blockTime:1800000001,transaction:{message:wire.transaction.message,signatures:wire.signatures.map(s=>s.signature)},meta:{err:null,fee:10000,preBalances,postBalances,preTokenBalances:[],postTokenBalances:[],loadedAddresses:{writable:[],readonly:[]}}});
 f.clock.slot=slot+10;
 assert.notEqual((await f.call(path,{},recipient)).data.status,'finalized');
 postBalances[0]++;
 const paid=await f.call(path,{},recipient);assert.equal(paid.data.status,'finalized');assert.equal(paid.data.balanceDeltaVerified,true);assert.equal(paid.data.signature,signature);
 assert.equal((await f.call(path,body,recipient)).data.signature,signature);assert.equal(sends,1);
 assert.equal((await list()).data.claims[0].status,'paid');
 const replay=await claimReferralReward({session,claim,request,assertCurrent:app.assertWalletSessionCurrent,ensureSession:async()=>true});
 assert.equal(replay.signature,signature);assert.equal(prompts,1);assert.equal(sends,1);
});
test('Paired Devnet referral claim proves canonical token accounts, exact wallet rent and one funded transfer',t=>pairedClaim(t,{}));
test('Existing referral ATA cannot be recreated at wallet expense after closure',t=>pairedClaim(t,{existing:true}));
test('Token-2022 referral ATA created before landing credits the same recipient without charging quoted rent',t=>pairedClaim(t,{token2022:true,created:true}));
test('Token-2022 referral claim funds only the approved ImmutableOwner account allocation',t=>pairedClaim(t,{token2022:true}));
async function pairedClaim(t,{existing=false,created=false,token2022=false}){
 const f=await fixture(t),trader=await f.login(1),recipient=await f.login(2),wallet=sourceKey(2),vault=sourceKey(4),quoteMint=sourceKey(9);
 const paired={...terms,quoteMint,quoteDecimals:6},mint=new PublicKey(quoteMint),rent=token2022?2074080:2039280;
 const program=token2022?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID;
 const ata=owner=>String(getAssociatedTokenAddressSync(mint,new PublicKey(owner),true,program)),source=ata(vault),destination=ata(wallet);
 const mintInfo={...f.accounts.get(terms.mint),owner:program};
 f.accounts.set(quoteMint,{...mintInfo,owner:new PublicKey(sourceKey(80))});
 assert.notEqual((await f.call('quote',paired,trader)).status,200);
 if(token2022){
  for(const type of [ExtensionType.TransferFeeConfig,ExtensionType.TransferHook]){
   const data=Buffer.alloc(170);mintInfo.data.copy(data);data[165]=1;data.writeUInt16LE(type,166);
   f.accounts.set(quoteMint,{...mintInfo,data});assert.notEqual((await f.call('quote',paired,trader)).status,200);
  }
 }
 f.accounts.set(quoteMint,mintInfo);
 assert.notEqual((await f.call('quote',{...paired,quoteDecimals:9},trader)).status,200);
 const response=await f.call('quote',paired,trader);assert.equal(response.status,200,'paired quote');const quote=response.data;
 const original=(await f.store.read()).appTradeReferralQuotes[quote.id];
 const event=plainTradeEventFixture(f,{id:quote.id,originalQuote:original,slot:f.clock.slot+100});
 const path='claims/'+quote.id+'/1';
 assert.equal((await f.call('record',{quoteId:quote.id,signature:event.signature},trader)).status,200,'paired funding');
 claimBank(f);
 f.connection.getMinimumBalanceForRentExemption=async size=>size===0?890880:size===165?2039280:size===170?2074080:assert.fail('unreviewed account size');
 const account=(owner,amount,state=1)=>{
  const data=Buffer.alloc(token2022?getAccountLen([ExtensionType.ImmutableOwner]):AccountLayout.span);
  AccountLayout.encode({mint,owner:new PublicKey(owner),amount,delegateOption:0,delegate:PublicKey.default,state,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);
  if(token2022){data[165]=2;data.writeUInt16LE(ExtensionType.ImmutableOwner,166);}
  return {owner:program,lamports:rent,executable:false,data};
 };
 f.accounts.set(source,account(vault,60000n));
 if(existing)f.accounts.set(destination,account(wallet,17n));
 const approval=(await f.call(path,{},recipient)).data;
 assert.equal(approval.status,'awaiting-wallet-signature','paired approval');
 assert.equal(approval.asset,quoteMint);assert.equal(approval.quoteDecimals,6);assert.equal(approval.amountLamports,undefined);
 const tx=Transaction.from(Buffer.from(approval.transaction,'base64')),sign=transaction=>{
  transaction.partialSign(Keypair.fromSecretKey(pair(2).secretKey));
  return transaction.serialize({requireAllSignatures:false}).toString('base64');
 };
 assert.equal(String(tx.feePayer),wallet);assert.equal(tx.instructions.length,existing?2:3);
 assert.equal(String(tx.instructions[existing?0:1].programId),String(program));
 const changed=Transaction.from(Buffer.from(approval.transaction,'base64'));changed.instructions[existing?0:1].keys[2].pubkey=new PublicKey(sourceKey(84));
 assert.notEqual((await f.call(path,{walletSignedTransaction:sign(changed)},recipient)).status,200);
 const signed=sign(tx),body={walletSignedTransaction:signed};let wire,sends=0;
 f.connection.sendRawTransaction=async(bytes,options)=>{
  wire=decodeCustodyWire(Buffer.from(bytes).toString('base64'));assert.equal(++sends,1);assert.equal(options.maxRetries,0);
  assert.deepEqual(wire.requiredSigners,[wallet,vault]);assert.equal(wire.signatures.length,2);
  assert.equal(wire.messageHash,decodeCustodyWire(signed).messageHash);throw Error('Lost acknowledgement.');
 };
 for(const invalid of [account(vault,59999n),account(vault,60000n,2),account(wallet,60000n)]){
  f.accounts.set(source,invalid);assert.notEqual((await f.call(path,body,recipient)).status,200);assert.equal(sends,0);
 }
 f.accounts.set(source,account(vault,60000n));
 if(existing){
  f.accounts.delete(destination);assert.notEqual((await f.call(path,body,recipient)).status,200);assert.equal(sends,0);
  f.accounts.set(destination,account(wallet,17n));
 }
 let appeared=false;
 if(created){
  const read=f.connection.getMultipleAccountsInfoAndContext;
  f.connection.getMultipleAccountsInfoAndContext=async(keys,...args)=>{
   if(!appeared&&keys.some(k=>String(k)===destination)){
    const result=await f.control.query("SELECT payload FROM funded_private.custody_reservations WHERE payload->'request'->>'intentId'=$1",['app-trade-referral:'+quote.id+':1']);
    if(result.rows.length){
     const [row]=result.rows;assert.equal(row.payload.quote.quote.walletRentLamports,String(rent));
     assert.equal(row.payload.signerInvocations?.length||0,0);assert.equal(sends,0);
     appeared=true;f.accounts.set(destination,account(wallet,17n));
    }
   }
   return read(keys,...args);
  };
 }
 const pending=await f.call(path,body,recipient);assert.equal(pending.data.status,'verification-pending','paired signature');assert.equal(appeared,created);assert.equal(sends,1);
 const signature=wire.signatures[0].signature,slot=f.clock.slot+10,keys=wire.transaction.message.staticAccountKeys.map(String),preBalances=keys.map(()=>4000000000);
 const src=keys.indexOf(source),dest=keys.indexOf(destination);assert(src>1&&dest>1);preBalances[src]=rent;preBalances[dest]=0;
 const postBalances=[...preBalances];postBalances[0]-=10000+rent;postBalances[dest]=rent;
 const token=(accountIndex,owner,amount)=>({accountIndex,owner,mint:quoteMint,programId:String(program),uiTokenAmount:{amount,decimals:6}});
 const preTokenBalances=[token(src,vault,'60000')],postTokenBalances=[token(src,vault,'0'),token(dest,wallet,'59999')];
 f.transactions.set(signature,{slot,blockTime:1800000001,transaction:{message:wire.transaction.message,signatures:wire.signatures.map(s=>s.signature)},meta:{err:null,fee:10000,preBalances,postBalances,preTokenBalances,postTokenBalances,loadedAddresses:{writable:[],readonly:[]}}});
 f.clock.slot=slot+10;f.accounts.set(source,account(vault,0n));f.accounts.set(destination,account(wallet,60000n));
 assert.notEqual((await f.call(path,{},recipient)).data.status,'finalized');
 postTokenBalances[1].uiTokenAmount.amount='60000';postBalances[0]++;postBalances[dest]--;
 assert.notEqual((await f.call(path,{},recipient)).data.status,'finalized');
 postBalances[0]--;postBalances[dest]++;
 if(existing||created){
  if(existing)assert.notEqual((await f.call(path,{},recipient)).data.status,'finalized','unapproved account rent');
  preBalances[dest]=rent;postBalances[0]+=rent;preTokenBalances.push(token(dest,wallet,'17'));postTokenBalances[1].uiTokenAmount.amount='60017';
  f.accounts.set(destination,account(wallet,60017n));
  preTokenBalances[1].owner=sourceKey(33);
  assert.notEqual((await f.call(path,{},recipient)).data.status,'finalized','unrelated ATA');
  preTokenBalances[1].owner=wallet;
 }
 const paid=await f.call(path,{},recipient);assert.equal(paid.data.status,'finalized');assert.equal(paid.data.balanceDeltaVerified,true);assert.equal(paid.data.signature,signature);
 f.accounts.delete(destination);
 assert.equal((await f.call(path,body,recipient)).data.signature,signature);assert.equal(sends,1);
 assert.equal((await f.call('claims?wallet='+wallet,undefined,recipient,origin,'GET')).data.claims[0].status,'paid');
}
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
