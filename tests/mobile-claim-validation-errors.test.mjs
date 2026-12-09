import test from 'node:test';
import assert from 'node:assert/strict';
import {ComputeBudgetProgram,Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {createMobileWalletRelay} from '../server/mobile-wallet-relay.mjs';

const origin='https://funded.vip',id='c'.repeat(48),pollToken='d'.repeat(64);
async function fixture(){
 const wallet=Keypair.generate(),authority=Keypair.generate();
 const original=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
  .add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:wallet.publicKey,lamports:2448848}));
 const relay=createMobileWalletRelay({appOrigin:origin});
 const call=async(path,body,method='POST')=>{
  let status,data;
  await relay.handle({method,headers:{origin,'x-mobile-wallet-token':pollToken}},
   {writeHead(s){status=s;},end(value){data=JSON.parse(String(value));}},new URL(path,origin),async()=>body);
  return{status,data};
 };
 const registered=await call('/api/mobile-wallet/relay',{id,pollToken,transactionRequest:{publicKey:String(wallet.publicKey),
  transaction:original.serialize({requireAllSignatures:false}).toString('base64'),summary:{kind:'claim',amountLamports:'2448848'}}});
 assert.equal(registered.status,201);
 return{wallet,authority,original,call};
}
for(const [name,code,change] of [
 ['excessive compute prefix','priority-fee-too-high',({original})=>original.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:1000000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000001}))],
 ['blockhash','blockhash-changed',({original})=>{original.recentBlockhash=Keypair.generate().publicKey.toBase58();}],
 ['fee payer','fee-payer-changed',({original,authority})=>{original.feePayer=authority.publicKey;original.signatures=[];}],
 ['missing wallet signature','wallet-signature-missing',()=>{}],
 ['invalid wallet signature','wallet-signature-invalid',({original,wallet})=>{original.addSignature(wallet.publicKey,Buffer.alloc(64,1));}],
 ['additional authority signature','other-signature-invalid',({original,authority})=>original.partialSign(authority)],
 ['payout mutation with fee prefix','instructions-changed',({original})=>{original.instructions[0].data[4]^=1;original.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}));}],
 ['duplicate compute limits','unsafe-compute-budget',({original})=>original.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitLimit({units:300000}))],
])test(`mobile claim identifies ${name} rejection and retains an unsigned pending flow`,async()=>{
 const f=await fixture();
 change(f);
 if(name==='fee payer')f.original.partialSign(f.authority);
 else if(!name.includes('wallet signature'))f.original.partialSign(f.wallet);
 const response=await f.call('/api/mobile-wallet/trade/'+id,{transaction:f.original.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
 assert.equal(response.status,400);
 assert.equal(response.data.code,code);
 if(code==='priority-fee-too-high')assert.match(response.data.error,/0\.005000001 SOL priority fee/);
 const polled=await f.call('/api/mobile-wallet/relay/'+id,null,'GET');
 assert.deepEqual(polled.data,{status:'pending'});
 const status=await f.call('/api/mobile-wallet/trade-status/'+id,null,'GET');
 assert.equal(status.data.status,'review');
 assert.equal(status.data.signature,undefined);
});

test('mobile claim preserves a bounded Phantom fee prefix and returns only the wallet signature',async()=>{
 const f=await fixture();f.original.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}));
 f.original.partialSign(f.wallet);const wire=f.original.serialize({requireAllSignatures:false}).toString('base64');
 assert.equal((await f.call('/api/mobile-wallet/trade/'+id,{transaction:wire})).status,200);
 const result=await f.call('/api/mobile-wallet/relay/'+id,null,'GET');
 const bs58=(await import('bs58')).default;
 assert.deepEqual(Buffer.from(bs58.decode(result.data.result.transaction)),Buffer.from(wire,'base64'));
 assert.equal(f.original.signatures.find(entry=>entry.publicKey.equals(f.authority.publicKey)).signature,null);
});

for(const symbol of ['TEST1','a'.repeat(16),undefined,'','  ','a'.repeat(17),'TEST\n1','<TEST>'])
test(`mobile claim symbol metadata validation: ${JSON.stringify(symbol)}`,async()=>{
 const f=await fixture(),valid=symbol===undefined||symbol==='TEST1'||symbol==='a'.repeat(16);
 const result=await f.call('/api/mobile-wallet/relay',{id:'e'.repeat(48),pollToken,transactionRequest:{
  publicKey:String(f.wallet.publicKey),transaction:f.original.serialize({requireAllSignatures:false}).toString('base64'),
  summary:{kind:'claim',tokenSymbol:symbol}}});
 assert.equal(result.status,valid?201:400);
});
