import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {watchClaimPayments,confirmedClaimMessage} from '../src/features/shared/claim-confirm-watch.js';

const wallet=Keypair.generate(),app=Keypair.generate();
const signedClaim=()=>{const tx=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
 .add(SystemProgram.transfer({fromPubkey:app.publicKey,toPubkey:wallet.publicKey,lamports:5}));tx.partialSign(app);tx.partialSign(wallet);
 return{base64:tx.serialize().toString('base64'),signature:bs58.encode(tx.signature)};};
function appState(statuses){
 const asked=[];
 return{asked,bs58,getSolana:async()=>({Transaction}),base64ToBytes:b=>Buffer.from(b,'base64'),
  getTradePreviewConnection:async()=>({getSignatureStatuses:async sigs=>{asked.push(sigs);return{value:statuses.shift()||sigs.map(()=>null)};}})};
}
const session={address:wallet.publicKey.toBase58()},sleep=async()=>{};

test('reports paid once every approved claim is confirmed without error',async()=>{
 const a=signedClaim(),b=signedClaim(),state=appState([[null,null],[{confirmationStatus:'confirmed'},{confirmationStatus:'processed'}],[{confirmationStatus:'finalized'},{confirmationStatus:'confirmed'}]]);
 let paid=null;
 const done=await watchClaimPayments(state,session,{sleep,results:[{walletSignedTransactions:[a.base64,b.base64]}],
  preparedList:[{amountLamports:'1500000'}],onConfirmed:value=>{paid=value;}});
 assert.equal(done,true);assert.deepEqual(paid,{amountLamports:'1500000',signatures:[a.signature,b.signature]});
 assert.equal(state.asked.length,3);
 assert.equal(confirmedClaimMessage(paid,v=>(Number(v)/1e9).toString(),'creator fees'),'Paid 0.0015 SOL (creator fees). Confirmed on Solana; the final check finishes in the background.');
});

test('a failed transaction, another wallet, X or pair-token approvals are never reported paid',async()=>{
 const a=signedClaim();let paid=false;const onConfirmed=()=>{paid=true;};
 assert.equal(await watchClaimPayments(appState([[{confirmationStatus:'confirmed',err:{InstructionError:[0,'Custom']}}]]),session,{sleep,results:[{walletSignedTransaction:a.base64}],preparedList:[{amountLamports:'1'}],onConfirmed}),false);
 assert.equal(await watchClaimPayments(appState([[{confirmationStatus:'confirmed'}]]),{address:Keypair.generate().publicKey.toBase58()},{sleep,results:[{walletSignedTransaction:a.base64}],preparedList:[{}],onConfirmed}),false);
 assert.equal(await watchClaimPayments(appState([[{confirmationStatus:'confirmed'}]]),session,{sleep,results:[{walletSignedTransaction:a.base64}],preparedList:[{mode:'x-recipient-wallet-v1'}],onConfirmed}),false);
 assert.equal(await watchClaimPayments(appState([]),session,{sleep,maxPolls:3,results:[{walletSignedTransaction:a.base64}],preparedList:[{asset:'SOL',quoteDecimals:9,amountRaw:'7'}],onConfirmed}),false,'never confirmed');
 assert.equal(paid,false);
});

test('a trading-fee SOL claim reports its raw lamports',async()=>{
 const a=signedClaim();let paid=null;
 await watchClaimPayments(appState([[{confirmationStatus:'confirmed'}]]),session,{sleep,results:[{walletSignedTransaction:a.base64}],
  preparedList:[{asset:'SOL',quoteDecimals:9,amountRaw:'2500'}],onConfirmed:value=>{paid=value;}});
 assert.equal(paid.amountLamports,'2500');
});
