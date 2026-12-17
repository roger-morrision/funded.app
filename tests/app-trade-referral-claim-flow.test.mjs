import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import bs58 from 'bs58';
import {createAppTradeReferralClaims} from '../server/app-trade-referral-claims.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

const wallet=Keypair.generate(),signer=Keypair.generate(),quoteId='q1';
const quote={id:quoteId,cluster:'devnet',mint:Keypair.generate().publicKey.toBase58(),quoteMint:String(NATIVE_MINT),quoteDecimals:9,
 referralVault:signer.publicKey.toBase58(),levels:[{level:1,recipient:wallet.publicKey.toBase58(),amountRaw:'5000000'}]};

function harness(){
 let state={appTradeReferralReceipts:{[quoteId]:{finalized:true,quote}}},height=1000,valid=true,landed=false;
 const sent=[],calls=[];
 const store={read:async()=>structuredClone(state),update:async fn=>{const next=structuredClone(state);const out=fn(next);state=next;return structuredClone(out);}};
 const connection={
  getGenesisHash:async()=>SOLANA_GENESIS.devnet,
  getLatestBlockhash:async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:height+150}),
  getSlot:async()=>500,getBalance:async()=>5e9,getMinimumBalanceForRentExemption:async()=>890880,
  simulateTransaction:async()=>{calls.push('simulate');return{value:{err:null}};},
  getBlockHeight:async()=>height,
  isBlockhashValid:async()=>({value:valid}),
  sendRawTransaction:async bytes=>{const tx=Transaction.from(bytes);assert.ok(tx.verifySignatures());sent.push(bs58.encode(tx.signature));return sent.at(-1);},
  getSignatureStatuses:async()=>({value:[landed?{confirmationStatus:'confirmed',err:null}:null]}),
  getParsedTransaction:async()=>null,getTransaction:async()=>null,getSignaturesForAddress:async()=>[],
 };
 const claims=createAppTradeReferralClaims({store,connection,cluster:'devnet',referralSigner:async()=>signer});
 return{claims,sent,calls,get state(){return state;},setHeight(h){height=h;},expire(){valid=false;},land(){landed=true;}};
}
const ask=h=>h.claims.claim({wallet:wallet.publicKey.toBase58(),quoteId,level:1});
const approve=(h,request)=>{const tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(wallet);
 return h.claims.claim({wallet:wallet.publicKey.toBase58(),quoteId,level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});};

test('the claim arrives co-signed; claiming again re-shows the same approval',async()=>{
 const h=harness(),first=await ask(h);
 assert.equal(first.status,'awaiting-wallet-signature');assert.equal(first.authorityPresigned,true);
 assert.ok(Transaction.from(Buffer.from(first.transaction,'base64')).signatures.find(s=>s.publicKey.equals(signer.publicKey)).signature);
 const again=await ask(h);
 assert.equal(again.transaction,first.transaction,'no second claim is prepared while the first is valid');
 assert.equal(h.calls.length,1,'simulated once');
 const listed=await h.claims.claims(wallet.publicKey.toBase58());
 assert.equal(listed.claims[0].status,'claimable');assert.equal(listed.claims[0].approvalOpen,true);
 assert.equal(listed.claims[0].payment.transaction,undefined);assert.equal(listed.claims[0].payment.presign,undefined);
});

test('after the wallet signs the exact claim is sent once and shows as in progress',async()=>{
 const h=harness(),request=await ask(h);h.land();
 const result=await approve(h,request);
 assert.equal(result.status,'verification-pending');
 assert.equal(h.state.appTradeReferralPayments[quoteId+':1'].status,'pending');
 assert.equal(new Set(h.sent).size,1);
 assert.equal((await h.claims.claims(wallet.publicKey.toBase58())).claims[0].status,'verification-pending');
});

test('an approved claim that expired without landing returns to claimable and keeps its history',async()=>{
 const h=harness(),request=await ask(h);
 await approve(h,request);
 h.expire();
 const listed=await h.claims.claims(wallet.publicKey.toBase58());
 assert.equal(listed.claims[0].status,'claimable');
 const row=h.state.appTradeReferralPayments[quoteId+':1'];
 assert.equal(row.history.at(-1).status,'expired-unsent');assert.equal(row.signedTransaction,undefined);
});

test('a near-expiry approval is replaced only after it expired and never landed',async()=>{
 const h=harness(),first=await ask(h);
 h.setHeight(1000+150-10);
 await assert.rejects(ask(h),error=>error.code==='CLAIM_APPROVAL_SETTLING');
 h.expire();
 const next=await ask(h);
 assert.notEqual(next.transaction,first.transaction);assert.equal(h.sent.length,0);
});
