import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,SystemProgram,PublicKey,ComputeBudgetProgram} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,MintLayout,decodeTransferCheckedInstruction} from '@solana/spl-token';
import {createAppTradeReferralClaims} from '../server/app-trade-referral-claims.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import bs58 from 'bs58';
const signer=Keypair.fromSeed(new Uint8Array(32).fill(31)),wallet=Keypair.fromSeed(new Uint8Array(32).fill(32));
function chainReceipt(state,result){
 const signed=Transaction.from(Buffer.from(state.appTradeReferralPayments['q:1'].signedTransaction,'base64')),message=signed.compileMessage();
 const meta={...result.meta};
 for(const field of ['preBalances','postBalances'])if(meta[field])meta[field]=[...meta[field],...Array(message.accountKeys.length-meta[field].length).fill(1)];
 return {...result,meta,transaction:{signatures:signed.signatures.map(row=>bs58.encode(row.signature)),
  message:{accountKeys:message.accountKeys.map((pubkey,index)=>({pubkey,signer:index<message.header.numRequiredSignatures}))}}};
}
function setup(){
 const state={appTradeReferralReceipts:{q:{finalized:true,signature:'1'.repeat(88),quote:{id:'q',cluster:'devnet',quoteMint:String(NATIVE_MINT),quoteDecimals:9,
  referralVault:String(signer.publicKey),levels:[{level:1,recipient:String(wallet.publicKey),amountRaw:'60000'}]}}}};
 const store={read:async()=>structuredClone(state),update:async fn=>fn(state)};let sends=0;
 const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getLatestBlockhash:async()=>({blockhash:String(Keypair.generate().publicKey),lastValidBlockHeight:200}),
  getBalance:async()=>10000000,getMinimumBalanceForRentExemption:async()=>890880,isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>1,
  getSignatureStatuses:async()=>({value:[null]}),getParsedTransaction:async()=>null,
  sendRawTransaction:async()=>{sends++;assert.ok(state.appTradeReferralPayments['q:1'].signedTransaction);throw Error('connection reset');}};
 connection.getTransaction=async signature=>{
  const parsed=await connection.getParsedTransaction(signature);if(!parsed)return null;
  const signed=Transaction.from(Buffer.from(state.appTradeReferralPayments['q:1'].signedTransaction,'base64'));
  return {slot:parsed.slot,meta:parsed.meta,transaction:{message:signed.compileMessage(),signatures:signed.signatures.map(row=>bs58.encode(row.signature))}};
 };
 return {state,store,connection,sends:()=>sends,claims:createAppTradeReferralClaims({store,connection,cluster:'devnet',referralSigner:()=>signer})};
}

test('priority claim fee failures stop the actual service before journal, authority signing or transport',async()=>{
 for(const fee of [null,12000]){
  const {claims,state,store,connection,sends}=setup();
  const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
  const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));
  tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:10000}));
  tx.partialSign(wallet);
  let writes=0;store.update=async()=>{writes++;throw Error('must not journal or authority-sign an unaffordable approval');};
  connection.getFeeForMessage=async message=>{assert.deepEqual(message.serialize(),tx.serializeMessage());return {value:fee};};
  connection.getBalance=async()=>901000;
  await assert.rejects(claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}),
   error=>error.code===(fee===null?'WALLET_CLAIM_FEE_UNAVAILABLE':'WALLET_FEE_FUNDS_REQUIRED'));
  assert.equal(writes,0);assert.equal(sends(),0);assert.equal(state.appTradeReferralPayments,undefined);
 }
});

test('priority approval is cosigned and durably submitted unchanged, with original replay retained',async()=>{
 const {claims,state,connection,sends}=setup();
 const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));
 tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:10000}));
 tx.partialSign(wallet);const message=tx.serializeMessage(),walletSignature=Buffer.from(tx.signature);
 connection.getFeeForMessage=async()=>({value:12000});
 const result=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 const saved=state.appTradeReferralPayments['q:1'],signed=Transaction.from(Buffer.from(saved.signedTransaction,'base64'));
 assert.deepEqual(signed.serializeMessage(),message);assert.deepEqual(signed.signature,walletSignature);assert.equal(signed.verifySignatures(),true);
 connection.getFeeForMessage=async()=>{throw Error('a known original must not request a new approval fee');};
 assert.equal((await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1})).signature,result.signature);
 assert.equal(state.appTradeReferralPayments['q:1'].signedTransaction,saved.signedTransaction);assert.ok(sends()>0);
});

test('Token-2022 priority claim reserves ImmutableOwner ATA rent above the legacy threshold before signing',async()=>{
 const {claims,state,store,connection,sends}=setup(),mint=Keypair.generate().publicKey;
 state.appTradeReferralReceipts.q.quote.quoteMint=String(mint);state.appTradeReferralReceipts.q.quote.quoteDecimals=6;
 const data=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000n,
  decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);
 connection.getAccountInfo=async address=>address.equals(mint)?{data,owner:TOKEN_2022_PROGRAM_ID}:null;
 connection.getMinimumBalanceForRentExemption=async size=>size===170?2074080:size===165?2039280:890880;
 connection.getBalance=async()=>890880+12000+2039280;connection.getFeeForMessage=async()=>({value:12000});
 const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));
 tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:10000}));tx.partialSign(wallet);
 let writes=0;store.update=async()=>{writes++;throw Error('must not sign or journal');};
 await assert.rejects(claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}),
  error=>error.code==='WALLET_FEE_FUNDS_REQUIRED'&&error.minimumTopUpLamports==='34800');
 assert.equal(writes,0);assert.equal(sends(),0);assert.equal(state.appTradeReferralPayments,undefined);
});
test('claims derive recipient and amount from finalized saved entitlement only',async()=>{
 const {claims}=setup();await assert.rejects(claims.claim({wallet:String(signer.publicKey),quoteId:'q',level:1}),/belong|recipient/i);
 const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,amountRaw:'999999'});
 assert.equal(prepared.status,'awaiting-wallet-signature');assert.equal(prepared.amountRaw,'60000');
 assert.equal(String(Transaction.from(Buffer.from(prepared.transaction,'base64')).feePayer),String(wallet.publicKey));
});

test('equal entitlements require distinct exact wallet approvals even with the same blockhash',async()=>{
 const {claims,state,connection}=setup(),owner=String(wallet.publicKey);
 state.appTradeReferralReceipts.q2=structuredClone(state.appTradeReferralReceipts.q);state.appTradeReferralReceipts.q2.quote.id='q2';
 const blockhash=String(Keypair.generate().publicKey);connection.getLatestBlockhash=async()=>({blockhash,lastValidBlockHeight:200});
 const first=await claims.claim({wallet:owner,quoteId:'q',level:1}),second=await claims.claim({wallet:owner,quoteId:'q2',level:1});
 const tx=Transaction.from(Buffer.from(first.transaction,'base64')),other=Transaction.from(Buffer.from(second.transaction,'base64'));
 assert.notDeepEqual(tx.serializeMessage(),other.serializeMessage());
 assert.equal(tx.instructions.at(-1).data.toString(),'app-trade-referral-claim:q:1');
 tx.partialSign(wallet);const approval=tx.serialize({requireAllSignatures:false}).toString('base64');
 await claims.claim({wallet:owner,quoteId:'q',level:1,walletSignedTransaction:approval});
 await assert.rejects(claims.claim({wallet:owner,quoteId:'q2',level:1,walletSignedTransaction:approval}),/no longer matches/i);
 assert.equal(state.appTradeReferralPayments['q2:1'],undefined);
 other.partialSign(wallet);await claims.claim({wallet:owner,quoteId:'q2',level:1,walletSignedTransaction:other.serialize({requireAllSignatures:false}).toString('base64')});
 assert.notEqual(state.appTradeReferralPayments['q:1'].signature,state.appTradeReferralPayments['q2:1'].signature);
 assert.equal(await claims.reservedLamports(),120000n);
});

for(const history of [false,true])test(`an approval signature already journaled in another ${history?'historical':'active'} attempt cannot be signed again`,async()=>{
 const {claims,state,sends}=setup(),request={wallet:String(wallet.publicKey),quoteId:'q',level:1};
 const prepared=await claims.claim(request),tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const previous={signature:bs58.encode(tx.signature)};
 state.appTradeReferralPayments={other:history?{history:[previous]}:previous};
 await assert.rejects(claims.claim({...request,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}),/already.*attempt|signature.*used/i);
 assert.equal(state.appTradeReferralPayments['q:1'],undefined);assert.equal(sends(),0);
});

test('a pre-memo pending attempt reconciles its original signed wire without preparing a replacement',async()=>{
 const {claims,state,connection}=setup(),tx=new Transaction({feePayer:wallet.publicKey,recentBlockhash:String(Keypair.generate().publicKey)})
  .add(SystemProgram.transfer({fromPubkey:signer.publicKey,toPubkey:wallet.publicKey,lamports:60000}));
 tx.sign(wallet,signer);const signature=bs58.encode(tx.signature),wire=tx.serialize().toString('base64');
 state.appTradeReferralPayments={'q:1':{id:'q:1',quoteId:'q',level:1,wallet:String(wallet.publicKey),source:String(signer.publicKey),
  amountRaw:'60000',quoteMint:String(NATIVE_MINT),quoteDecimals:9,signature,signedTransaction:wire,status:'pending'}};
 connection.getLatestBlockhash=async()=>{throw Error('must not prepare replacement');};
 connection.sendRawTransaction=async bytes=>{assert.equal(bytes.toString('base64'),wire);return signature;};
 const result=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 assert.equal(result.signature,signature);assert.equal(result.status,'verification-pending');
 assert.equal(state.appTradeReferralPayments['q:1'].signedTransaction,wire);
});
test('uncertain broadcast persists exact signed wire and never refreshes or re-signs',async()=>{
 const context=setup(),{claims,state,connection}=context;
 const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const first=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 assert.equal(first.status,'verification-pending');const saved=structuredClone(state.appTradeReferralPayments['q:1']);
 connection.getLatestBlockhash=async()=>{throw Error('must not refresh');};
 const repeat=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 assert.equal(repeat.signature,first.signature);assert.equal(state.appTradeReferralPayments['q:1'].signedTransaction,saved.signedTransaction);
 assert.equal(await claims.reservedLamports(),60000n);
 assert.ok(context.sends()>=1);
});
test('changed wallet payout instructions cannot obtain referral authority signature or broadcast',async()=>{
 const {claims,state,sends}=setup(),prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));
 tx.instructions=[SystemProgram.transfer({fromPubkey:signer.publicKey,toPubkey:wallet.publicKey,lamports:60001})];tx.partialSign(wallet);
 await assert.rejects(claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}),/no longer matches/i);
 assert.equal(sends(),0);assert.equal(state.appTradeReferralPayments,undefined);
});
test('finalized recipient-paid SOL receipt releases reserve once and repeat never broadcasts',async()=>{
 const context=setup(),{claims,connection,state}=context,prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const pending=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:null,slot:77}]});
 connection.getParsedTransaction=async()=>chainReceipt(state,{slot:77,blockTime:100,transaction:{signatures:[pending.signature],message:{accountKeys:[
  {pubkey:wallet.publicKey,signer:true},{pubkey:signer.publicKey,signer:true}]}},meta:{err:null,fee:10000,preBalances:[1000000,1000000],postBalances:[1050000,940000]}});
 const listed=await claims.claims(String(wallet.publicKey));assert.equal(listed.claims[0].status,'paid');assert.equal(listed.claims[0].payoutSignature,pending.signature);
 assert.equal(state.appTradeReferralPayments['q:1'].status,'paid');assert.equal(await claims.reservedLamports(),0n);
 const before=context.sends(),repeat=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 assert.equal(repeat.status,'finalized');assert.equal(repeat.balanceDeltaVerified,true);assert.equal(context.sends(),before);
});
test('paired claims retain actual asset, mint decimals and exact funded amount',async()=>{
 const context=setup(),{claims,connection,state}=context,mint=Keypair.fromSeed(new Uint8Array(32).fill(33)).publicKey;
 state.appTradeReferralReceipts.q.quote.quoteMint=String(mint);state.appTradeReferralReceipts.q.quote.quoteDecimals=6;
 const data=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000n,
  decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);
 connection.getAccountInfo=async address=>address.equals(mint)?{data,owner:TOKEN_PROGRAM_ID,executable:false,lamports:2000000}:null;
 const prepared=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64')),transfer=decodeTransferCheckedInstruction(tx.instructions[1]);
 assert.equal(transfer.data.amount,60000n);assert.equal(transfer.data.decimals,6);assert.ok(transfer.keys.mint.pubkey.equals(mint));
 assert.equal(prepared.asset,String(mint));assert.equal(await claims.reservedLamports(),0n);tx.partialSign(wallet);
 const pending=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:null,slot:78}]});
 const token=(owner,amount)=>({owner,mint:String(mint),uiTokenAmount:{decimals:6,amount}});
 connection.getParsedTransaction=async()=>chainReceipt(state,{slot:78,blockTime:100,transaction:{signatures:[pending.signature],message:{accountKeys:[
  {pubkey:wallet.publicKey,signer:true},{pubkey:signer.publicKey,signer:true}]}},meta:{err:null,
   preTokenBalances:[token(String(signer.publicKey),'100000'),token(String(wallet.publicKey),'1')],
   postTokenBalances:[token(String(signer.publicKey),'40000'),token(String(wallet.publicKey),'60001')]}});
 const paid=await claims.claim({wallet:String(wallet.publicKey),quoteId:'q',level:1});
 assert.equal(paid.status,'finalized');assert.equal(paid.quoteMint,String(mint));assert.equal(paid.amountRaw,'60000');
 assert.equal(paid.balanceDeltaVerified,true);
});
test('proven finalized failure restores owed claim and requires a fresh wallet approval before one successful payment',async()=>{
 const context=setup(),{claims,connection,state}=context,request={wallet:String(wallet.publicKey),quoteId:'q',level:1};
 const prepared=await claims.claim(request),tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const oldApproval=tx.serialize({requireAllSignatures:false}).toString('base64');
 const first=await claims.claim({...request,walletSignedTransaction:oldApproval});
 const failedError={InstructionError:[0,'InsufficientFunds']};
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:failedError,slot:80}]});
 connection.getParsedTransaction=async()=>chainReceipt(state,{slot:80,transaction:{signatures:[first.signature]},meta:{err:failedError}});
 const listed=await claims.claims(request.wallet);assert.equal(listed.claims[0].status,'claimable');
 assert.equal(listed.claims[0].recoverable,true);assert.equal(await claims.reservedLamports(),60000n);
 const recovered=state.appTradeReferralPayments['q:1'];assert.equal(recovered.history.length,1);
 assert.equal(recovered.history[0].signature,first.signature);assert.ok(recovered.history[0].signedTransaction);
 assert.equal(JSON.stringify(listed).includes(recovered.history[0].signedTransaction),false);
 const before=context.sends();await assert.rejects(claims.claim({...request,walletSignedTransaction:oldApproval}),/fresh|new wallet/i);
 assert.equal(context.sends(),before);
 const fresh=await claims.claim(request);assert.equal(fresh.status,'awaiting-wallet-signature');assert.equal(context.sends(),before);
 const nextTx=Transaction.from(Buffer.from(fresh.transaction,'base64'));assert.notEqual(nextTx.recentBlockhash,tx.recentBlockhash);nextTx.partialSign(wallet);
 connection.getSignatureStatuses=async()=>({value:[null]});connection.getParsedTransaction=async()=>null;
 const second=await claims.claim({...request,walletSignedTransaction:nextTx.serialize({requireAllSignatures:false}).toString('base64')});
 assert.notEqual(second.signature,first.signature);assert.equal(state.appTradeReferralPayments['q:1'].history.length,1);
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:null,slot:81}]});
 connection.getParsedTransaction=async()=>chainReceipt(state,{slot:81,blockTime:100,transaction:{signatures:[second.signature],message:{accountKeys:[
  {pubkey:wallet.publicKey,signer:true},{pubkey:signer.publicKey,signer:true}]}},meta:{err:null,fee:10000,preBalances:[1000000,1000000],postBalances:[1050000,940000]}});
 const paid=await claims.claim(request);assert.equal(paid.status,'finalized');assert.equal(paid.signature,second.signature);
 assert.equal(await claims.reservedLamports(),0n);const after=context.sends();await claims.claim(request);assert.equal(context.sends(),after);
});
test('unlanded or mismatched failure proof cannot unlock a fresh payout attempt',async()=>{
 const context=setup(),{claims,connection,state}=context,request={wallet:String(wallet.publicKey),quoteId:'q',level:1};
 const prepared=await claims.claim(request),tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const first=await claims.claim({...request,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 const original=state.appTradeReferralPayments['q:1'].signedTransaction;
 connection.getLatestBlockhash=async()=>{throw Error('must not replace uncertain attempt');};connection.getBlockHeight=async()=>1000000;
 const err={InstructionError:[0,'failed']};
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err,slot:90}]});
 connection.getParsedTransaction=async()=>({slot:90,transaction:{signatures:['2'.repeat(88)]},meta:{err}});
 assert.equal((await claims.claim(request)).signature,first.signature);
 connection.getSignatureStatuses=async()=>({value:[null]});connection.getParsedTransaction=async()=>null;
 assert.equal((await claims.claim(request)).signature,first.signature);
 assert.equal(state.appTradeReferralPayments['q:1'].signedTransaction,original);
 assert.equal(state.appTradeReferralPayments['q:1'].history,undefined);assert.equal(await claims.reservedLamports(),60000n);
});
test('unsafe or negative native balances and a mismatched landed message cannot settle a claim',async()=>{
 const {claims,connection,state}=setup(),request={wallet:String(wallet.publicKey),quoteId:'q',level:1};
 const prepared=await claims.claim(request),tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const pending=await claims.claim({...request,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:null,slot:91}]});
 let pre=[-1000000,-1000000],post=[-950000,-1060000];
 connection.getParsedTransaction=async()=>chainReceipt(state,{slot:91,blockTime:100,meta:{err:null,fee:10000,preBalances:pre,postBalances:post}});
 assert.equal((await claims.claim(request)).status,'verification-pending');
 pre=[2**53,2**53];post=[2**53+50000,2**53-60000];assert.equal((await claims.claim(request)).status,'verification-pending');
 pre=[1000000,1000000];post=[1050000,940000];
 const normal=connection.getParsedTransaction;
 connection.getParsedTransaction=async()=>{const receipt=await normal();receipt.meta.preBalances[2]=-1;return receipt;};
 assert.equal((await claims.claim(request)).status,'verification-pending');
 connection.getParsedTransaction=normal;
 connection.getTransaction=async()=>{const wrong=Transaction.from(Buffer.from(state.appTradeReferralPayments['q:1'].signedTransaction,'base64'));wrong.recentBlockhash=String(Keypair.generate().publicKey);
  return {slot:91,meta:{err:null},transaction:{message:wrong.compileMessage(),signatures:wrong.signatures.map(row=>bs58.encode(row.signature))}};};
 assert.equal((await claims.claim(request)).signature,pending.signature);assert.equal(state.appTradeReferralPayments['q:1'].status,'pending');
 assert.equal(await claims.reservedLamports(),60000n);
});
