import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import {walletClaimSigner,walletPaying,needsWalletSignature} from '../src/features/shared/wallet-claim.js';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {buildPairedClaimTransaction} from '../server/paired-claim-intent.mjs';
async function browser({kind='creator'}={}){
 const f=await pairedClaimFixture({kind}),stored=new Map(),calls={sign:0,latest:0},provider={signTransaction:async tx=>{calls.sign++;tx.partialSign(f.keys.wallet);return tx;}};
 const storage={getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value),removeItem:key=>stored.delete(key)},appState={EXPLORE_CLUSTER:'devnet',pairedClaimApprovalStorage:storage,
  getSolana:async()=>({Transaction}),base64ToBytes:value=>Buffer.from(value,'base64'),bytesToBase64:value=>Buffer.from(value).toString('base64'),assertWalletSessionCurrent:()=>{},
  getTradePreviewConnection:async()=>({getLatestBlockhash:async()=>{calls.latest++;return{blockhash:String(Keypair.generate().publicKey)};},getBlockHeight:async()=>400,isBlockhashValid:async()=>({value:true})})};
 const session={address:f.intent.wallet,provider},data={status:'awaiting-wallet-signature',pairedClaimOriginal:true,cluster:'devnet',generationId:f.intent.generationId,mint:f.intent.mint,wallet:f.intent.wallet,kind,intentId:f.pins.intentHash,transactions:[{intentId:f.pins.intentHash,phase:'funding',pairedClaimOriginal:true,blockhash:f.before.blockhash,lastValidBlockHeight:500,transactionBase64:buildPairedClaimTransaction({intent:f.intent,phase:'funding',before:f.before}).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')}]};
 return{f,stored,calls,provider,appState,session,data};
}

test('paired wallet approvals preserve the exact server blockhash and expiry without refreshing legacy transactions',async()=>{
 const b=await browser();assert.equal(needsWalletSignature(b.data),true);const [signed]=await walletClaimSigner(b.appState,b.session)([b.data]);
 assert.equal(b.calls.latest,0);assert.equal(b.calls.sign,1);assert.equal(signed.approvedTransactions[0].intentId,b.f.pins.intentHash);
 assert.equal(Transaction.from(Buffer.from(signed.approvedTransactions[0].transactionBase64,'base64')).recentBlockhash,b.f.before.blockhash);assert.equal(b.stored.size,1);
});

test('paired approved bytes are retained before POST and reused after an uncertain relay without another wallet prompt',async()=>{
 const b=await browser(),sign=data=>walletClaimSigner(b.appState,b.session)([data]).then(list=>list[0]);let calls=0,first;
 const request=async(_path,options)=>{if(!calls++)return{data:b.data};assert.equal(b.stored.size,1);first=options.body.approvedTransactions[0].transactionBase64;throw Error('Lost relay acknowledgement');};
 await assert.rejects(walletPaying(request,sign)('/api/tokens/'+b.f.intent.mint+'/paired-claim/creator',{method:'POST',body:{}}),/Lost/);
 calls=0;const again=await walletPaying(async(_path,options)=>!calls++?{data:b.data}:{data:{status:'verification-pending',wire:options.body.approvedTransactions[0].transactionBase64}},sign)('/api/tokens/'+b.f.intent.mint+'/paired-claim/creator',{method:'POST',body:{}});
 assert.equal(again.data.wire,first);assert.equal(b.calls.sign,1);
});

test('paired server lifetime, wallet, network, storage and wallet message mutations refuse without relay',async()=>{
 for(const mutation of ['expiry','wallet','mainnet','storage','wallet-blockhash']){
  const b=await browser();if(mutation==='expiry')b.data.transactions[0].lastValidBlockHeight=399;if(mutation==='wallet')b.data.wallet=b.f.intent.authority;if(mutation==='mainnet')b.appState.EXPLORE_CLUSTER='mainnet-beta';if(mutation==='storage')b.appState.pairedClaimApprovalStorage={getItem:()=>null,setItem:()=>{throw Error('storage unavailable');}};
  if(mutation==='wallet-blockhash')b.provider.signTransaction=async tx=>{b.calls.sign++;tx.recentBlockhash=String(Keypair.generate().publicKey);tx.partialSign(b.f.keys.wallet);return tx;};
  await assert.rejects(walletClaimSigner(b.appState,b.session)([b.data]),undefined,mutation);assert.equal(b.stored.size,0);assert.equal(b.calls.latest,0);
 }
});

test('paired signature retention precedes a wallet-session change observed after the approval returns',async()=>{
 const b=await browser();let changed=false;b.appState.assertWalletSessionCurrent=()=>{if(changed)throw Error('Wallet session changed');};
 b.provider.signTransaction=async tx=>{b.calls.sign++;tx.partialSign(b.f.keys.wallet);changed=true;return tx;};
 await assert.rejects(walletClaimSigner(b.appState,b.session)([b.data]),/session changed/);assert.equal(b.stored.size,1);
});

test('canonical typed X funding approval retains its original intent identity and full approved wire before relay',async()=>{
 const b=await browser({kind:'x'}),[signed]=await walletClaimSigner(b.appState,b.session)([b.data]);assert.equal(signed.intentId,b.f.pins.intentHash);assert.equal(signed.generationId,b.f.intent.generationId);assert.equal(b.stored.size,1);assert.equal(signed.approvedTransactions[0].intentId,b.f.pins.intentHash);assert.equal(b.calls.latest,0);
});
