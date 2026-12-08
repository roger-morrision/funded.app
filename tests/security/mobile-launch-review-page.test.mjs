import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {Keypair,SystemProgram,Transaction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {renderTradeSignerPage} from '../../server/trade-signer-page.mjs';
const payer=Keypair.fromSeed(new Uint8Array(32).fill(71)),mint=Keypair.fromSeed(new Uint8Array(32).fill(72));
const base={kind:'launch',mint:String(mint.publicKey),vault:String(mint.publicKey),tokenName:'Test',tokenSymbol:'TEST',reserveTokens:'30000000',expectedSol:'0.01',maximumSol:'0.011'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function page(summary,v0=false){
 const hash=payer.publicKey.toBase58(),ix=SystemProgram.createAccount({fromPubkey:payer.publicKey,newAccountPubkey:mint.publicKey,lamports:1,space:0,programId:SystemProgram.programId});
 const tx=v0?new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:hash,instructions:[ix]}).compileToV0Message())
  :new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(ix);
 const request={summary,publicKey:String(payer.publicKey),transaction:Buffer.from(tx.serialize({requireAllSignatures:false,verifySignatures:false})).toString('base64'),lastValidBlockHeight:100};
 const nodes=new Map(),posted=[];let signedVersion;
 const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{textContent:'',hidden:false,disabled:true,dataset:{},addEventListener(type,fn){this[type]=fn;}});return nodes.get(selector);};
 const fetch=async(url,init)=>{
  if(url.includes('/trade-request/')||url.includes('/trade-refresh/'))return{ok:true,json:async()=>request};
  if(url.includes('/trade-status/'))return{ok:true,json:async()=>({status:'signed'})};
  posted.push(JSON.parse(init.body));return{ok:true,json:async()=>({status:'signed'})};
 };
 const window={solanaWeb3:{Transaction,VersionedTransaction},scrollTo(){},phantom:{solana:{
  connect:async()=>({publicKey:payer.publicKey}),signTransaction:async transaction=>{
   signedVersion=transaction instanceof VersionedTransaction?'v0':'legacy';
   if(transaction instanceof VersionedTransaction)transaction.sign([payer]);else transaction.partialSign(payer);
   return transaction;
  },
 }}};
 const html=renderTradeSignerPage('a'.repeat(48)).html;
 const script=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]).find(s=>s.includes('function showReview'));
 const sandbox={window,document:{querySelector:node,body:{dataset:{}}},fetch,Uint8Array,BigInt,Number,URL,
  atob:s=>Buffer.from(s,'base64').toString('binary'),btoa:s=>Buffer.from(s,'binary').toString('base64'),setInterval:()=>0,clearInterval(){}};
 vm.runInNewContext(script,sandbox);
 await tick();await tick();return{node,posted,outcome:result=>sandbox.showOutcome(result),version:()=>signedVersion,approve:async()=>{await node('#sign').click();await tick();}};
}
test('the first setup approval is reviewable without claiming the coin or reserve already exists',async()=>{
 const f=await page({...base,stepKind:'initialize-mint-router'});
 assert.equal(f.node('#sign').disabled,false);assert.equal(f.node('#heading').textContent,'Review coin setup');
 assert.match(f.node('#intro').textContent,/separate approval/i);
 assert.match(f.node('#token-label').textContent,/Planned/);
 f.outcome({status:'finalized',signature:'2'.repeat(88),solDeltaLamports:'-10000',slot:1});
 assert.equal(f.node('#heading').textContent,'Setup transaction finalized');
 assert.doesNotMatch(f.node('#receipt-token').textContent,/sent to vault/);
});
for(const v0 of [false,true])test(`${v0?'v0':'legacy'} mobile launch returns the wallet-only signature for desktop completion`,async()=>{
 const f=await page({...base,stepKind:'launch'},v0);await f.approve();
 assert.equal(f.posted.length,1,f.node('#status').textContent);
 assert.equal(f.version(),v0?'v0':'legacy');
 const signed=VersionedTransaction.deserialize(Buffer.from(f.posted[0].transaction,'base64'));
 assert(signed.signatures[0].some(b=>b!==0));assert(signed.signatures[1].every(b=>b===0));
});
test('paired reserve payments display their actual token units',async()=>{
 const f=await page({...base,stepKind:'launch',paymentAmount:'1234567',maximumPaymentAmount:'1250000',paymentDecimals:6,paymentUnit:'USDC'});
 assert.equal(f.node('#sol-amount').textContent,'1.234567 USDC');assert.equal(f.node('#limit-amount').textContent,'1.25 USDC');
});
test('promotion and developer approvals describe their own assets and destination',async()=>{
 const burn=await page({...base,stepKind:'promotion-burn',burnTokenAmount:'25000',burnMint:String(mint.publicKey)});
 assert.equal(burn.node('#heading').textContent,'Review promotion burn');assert.equal(burn.node('#token-amount').textContent,'25,000 $RICH');
 const developer=await page({...base,stepKind:'developer-buy',paymentAmount:'1000000',maximumPaymentAmount:'1100000',paymentDecimals:6,paymentUnit:'USDC',developerBaseUnits:'123000000',tokenDecimals:6});
 assert.equal(developer.node('#trade-title').textContent,'Developer buy TEST');
 assert.equal(developer.node('#token-amount').textContent,'123 TEST');assert.match(developer.node('#fee-note').textContent,/developer lock/);
});

test('a wallet-paid claim is reviewable and approval does not claim the payout has finalized',async()=>{
 const f=await page({kind:'claim',mint:String(mint.publicKey),amountLamports:'123456789',recipient:String(payer.publicKey)});
 assert.equal(f.node('#sign').disabled,false,f.node('#status').textContent);
 assert.equal(f.node('#heading').textContent,'Review claim');
 assert.equal(f.node('#claim-amount').textContent,'0.123456789 SOL');
 assert.equal(f.node('#claim-recipient').textContent,String(payer.publicKey));
 await f.approve();assert.equal(f.posted.length,1);
 assert.equal(f.node('#heading').textContent,'Claim approved');
 assert.match(f.node('#outcome-detail').textContent,/desktop.*verification/i);
 assert.equal(f.node('#receipt-amounts').hidden,true);
});

test('a claim without a per-transaction SOL amount leaves the amount unavailable',async()=>{
 const f=await page({kind:'claim'});
 assert.equal(f.node('#sign').disabled,false,f.node('#status').textContent);
 assert.equal(f.node('#claim-amount-row').hidden,true);
 assert.equal(f.node('#claim-recipient').textContent,'Review destination in Phantom');
});
