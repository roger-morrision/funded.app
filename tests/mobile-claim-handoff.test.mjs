import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {createMobileWalletController} from '../src/features/wallet/mobile-controller.js';
import {walletClaimSigner} from '../src/features/shared/wallet-claim.js';
import {createMobileWalletRelay} from '../server/mobile-wallet-relay.mjs';
import {prepareWalletPaidClaim,verifyWalletPaidClaim} from '../server/wallet-paid-claim.mjs';

for(const recipientKind of ['wallet','vault','unavailable'])test(`a claim with ${recipientKind} destination survives the mobile handoff and returns a verifiable wallet signature`,async()=>{
 const origin='https://funded.vip',wallet=Keypair.generate(),authority=Keypair.generate(),mint=Keypair.generate().publicKey;
 const hash=Keypair.generate().publicKey.toBase58(),fresh=Keypair.generate().publicKey.toBase58();
 const recipient=recipientKind==='vault'?Keypair.generate().publicKey:wallet.publicKey;
 const recipientDetails=recipientKind==='unavailable'?{}:{recipient:String(recipient)};
 const instructions=[SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:recipient,lamports:123456789})];
 const relay=createMobileWalletRelay({appOrigin:origin,getLatestBlockhash:async()=>({blockhash:fresh,lastValidBlockHeight:999})});
 const fields=new Map(),field=id=>{if(!fields.has(id))fields.set(id,{});return fields.get(id);};
 const dialog={open:false,querySelector:()=>field('heading'),querySelectorAll:()=>[],showModal(){this.open=true;}};
 let provider,registered;
 async function call(path,body,method='POST',headers={}){
  let status,data;
  await relay.handle({method,headers:{origin,...headers}},{writeHead(s){status=s;},end(value){data=JSON.parse(String(value));}},new URL(path,origin),async()=>body);
  assert.ok(status>=200&&status<300,JSON.stringify(data));return data;
 }
 const session={publicKey:String(wallet.publicKey),session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:origin,chain:'solana',cluster:'devnet'})),wallet.secretKey)),
  secretKey:bs58.encode(new Uint8Array(32).fill(1)),phantomPublicKey:bs58.encode(new Uint8Array(32).fill(2))};
 const controller=createMobileWalletController({
  apiRequest:async(path,options={})=>{
   if(path==='/api/mobile-wallet/relay'){registered=options.body;return{available:true,data:await call(path,options.body)};}
   const id=registered.id;
   const request=await call(`/api/mobile-wallet/trade-request/${id}`,null,'GET');
   assert.deepEqual(request.summary,{kind:'claim',mint:String(mint),amountLamports:'123456789',...recipientDetails});
   assert.match(field('heading').textContent,/claim/i);
   const refreshed=await call(`/api/mobile-wallet/trade-refresh/${id}`,{});
   const transaction=Transaction.from(Buffer.from(refreshed.transaction,'base64'));transaction.partialSign(wallet);
   await call(`/api/mobile-wallet/trade/${id}`,{transaction:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
   return{available:true,data:await call(path,null,'GET',options.headers)};
  },getSolana:async()=>({PublicKey}),getWallet:()=>null,activateWallet:value=>{provider=value;},
  allowWalletReconnect(){},wasWalletManuallyDisconnected:()=>false,closeDialog:()=>{dialog.open=false;},showToast(){},
  window:{location:{origin,protocol:'https:'}},document:{querySelector:id=>id==='#mobile-wallet-dialog'?dialog:field(id)},
  sessionStorage:{getItem:()=>JSON.stringify(session),setItem(){},removeItem(){}}
 });
 assert.equal(await controller.restore(),true);
 const appState={assertWalletSessionCurrent(){},getSolana:async()=>({Transaction}),base64ToBytes:value=>Buffer.from(value,'base64'),
  bytesToBase64:value=>Buffer.from(value).toString('base64'),getTradePreviewConnection:async()=>({getLatestBlockhash:async()=>({blockhash:hash})})};
 const [signed]=await walletClaimSigner(appState,{address:String(wallet.publicKey),provider})([{mint:String(mint),amountLamports:'123456789',...recipientDetails,
  ...(recipientKind==='vault'?{step:'x-funding'}:{}),
  transaction:prepareWalletPaidClaim({instructions,wallet:wallet.publicKey,blockhash:hash})}]);
 const transaction=verifyWalletPaidClaim({signedTransaction:signed.walletSignedTransaction,instructions,wallet:wallet.publicKey,authority:authority.publicKey});
 assert.equal(transaction.recentBlockhash,fresh);
 transaction.partialSign(authority);assert.equal(transaction.verifySignatures(),true);
});
