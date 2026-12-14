import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {Keypair,PublicKey} from '@solana/web3.js';
import {createMobileWalletController} from '../../src/features/wallet/mobile-controller.js';
const origin='https://funded.vip',wallet=Keypair.fromSeed(new Uint8Array(32).fill(41));
function fixture({stripNonce=false,restore=false,cancelDuringProvider=false,failProvider=false,failStorage=false,referralContext,v3=false,walletReferral}={}){
 const fields=new Map();const field=id=>{if(!fields.has(id))fields.set(id,{textContent:'',hidden:false,closest:()=>dialog});return fields.get(id);};
 const dialog={open:false,querySelector:()=>field('heading'),querySelectorAll:()=>[],showModal(){this.open=true;}};
 const f={calls:[],activations:[],complete:[],toasts:[],challenge:{challengeId:'C'.repeat(43),kind:'phantom-connect',origin,cluster:'devnet',expiresAt:Date.now()+300000,appUrl:origin+'/?walletAuthNonce='+('a'.repeat(48))}};
 if(v3)f.challenge.appUrl+='&walletReferralBinding='+('b'.repeat(64));
 const original={publicKey:String(wallet.publicKey),session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:origin,chain:'solana',cluster:'devnet',timestamp:Math.floor(Date.now()/1000)})),wallet.secretKey)),secretKey:bs58.encode(new Uint8Array(32).fill(1)),phantomPublicKey:bs58.encode(new Uint8Array(32).fill(2))};
 f.controller=createMobileWalletController({
  getWalletSignInReferralContext:wallet=>{f.contextWallets=(f.contextWallets||[]).concat([wallet]);return referralContext;},
  acceptWalletReferralState:(data,address)=>{assert.equal(f.activations.length,0);f.cached={data,address};},
  apiRequest:async(path,options)=>{
   f.calls.push({path,options});
   if(path.endsWith('/combined/prepare'))return{available:true,data:f.challenge};
   if(path==='/api/mobile-wallet/relay')return{available:true,data:{callbackUrl:origin+'/api/mobile-wallet/callback/'+options.body.id}};
   if(path.includes('/relay/')){
    await f.controller.copyLink();const link=new URL(f.copiedLink);
    const dappKey=bs58.decode(link.searchParams.get('dapp_encryption_public_key')),phantom=nacl.box.keyPair(),nonce=nacl.randomBytes(24);
    const appUrl=stripNonce?origin:link.searchParams.get('app_url');f.requestedAppUrl=link.searchParams.get('app_url');f.qrImage=field('#mobile-wallet-qr').src;
    const session=bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:appUrl,chain:'solana',cluster:'devnet',timestamp:Math.floor(Date.now()/1000)})),wallet.secretKey));
    const approved={public_key:String(wallet.publicKey),session};const shared=nacl.box.before(dappKey,phantom.secretKey);
    return{available:true,data:{status:'complete',result:{phantom_encryption_public_key:bs58.encode(phantom.publicKey),nonce:bs58.encode(nonce),data:bs58.encode(nacl.box.after(Buffer.from(JSON.stringify(approved)),nonce,shared))}}};
   }
   throw Error('Unexpected API call '+path);
  },completeCombinedSignIn:async(input,{assertCurrent})=>{assertCurrent();f.complete.push(input);return{authenticated:true,wallet:String(wallet.publicKey),expiresAt:Date.now()+3600000,...(walletReferral?{walletReferral}:{})};},
  getSolana:async()=>{if(cancelDuringProvider)f.controller.cancel();if(failProvider)throw Error('Provider unavailable');return{PublicKey};},getWallet:()=>null,activateWallet:(...args)=>f.activations.push(args),allowWalletReconnect(){},wasWalletManuallyDisconnected:()=>false,
  closeDialog:()=>{dialog.open=false;},showToast:text=>f.toasts.push(text),window:{location:{origin,protocol:'https:'}},document:{querySelector:id=>id==='#mobile-wallet-dialog'?dialog:field(id)},
  navigator:{clipboard:{writeText:async link=>{f.copiedLink=link;}}},sessionStorage:{getItem:()=>restore?JSON.stringify(original):null,setItem(){if(failStorage)throw Error('Storage blocked');},removeItem(){}}
 });return f;
}
test('QR connection redeems its nonce-bound wallet proof and activates without a second automatic signature',async()=>{
 const f=fixture();await f.controller.open();assert.match(f.qrImage||'',/^data:image\//);assert.equal(f.requestedAppUrl,f.challenge.appUrl);assert.equal(f.activations.length,1);assert.equal(f.complete.length,1);
 assert.equal(f.activations[0][2].interactiveSignIn,false);assert.equal(f.activations[0][2].verifiedSignIn,String(wallet.publicKey));
 assert.equal(f.complete[0].kind,'phantom-connect');assert.equal(f.complete[0].wallet,String(wallet.publicKey));assert.equal(Object.hasOwn(f.complete[0],'secretKey'),false);
 assert.equal(f.calls.some(call=>call.path.includes('/next/')||call.options?.body?.signRequest),false);
});
// Since 0385d7e4 a failed combined sign-in asks for the ordinary sign-in message at connect
// time (interactiveSignIn), but it must never fabricate or redeem an unsigned session.
test('QR wallets that strip the nonce connect without fabricating auth and ask for the sign-in message at connect',async()=>{
 const f=fixture({stripNonce:true});await f.controller.open();assert.equal(f.activations.length,1);assert.equal(f.complete.length,0);
 assert.equal(f.activations[0][2].interactiveSignIn,true);assert(!f.activations[0][2].verifiedSignIn);
 assert.equal(f.calls.some(call=>call.path.includes('/next/')||call.options?.body?.signRequest),false);
});
test('restoring a saved mobile connection never automatically renews website ownership authentication',async()=>{
 const f=fixture({restore:true});assert.equal(await f.controller.restore(),true);assert.equal(f.activations[0][2]?.interactiveSignIn,false);assert.equal(f.complete.length,0);
});



test('QR cancellation or failure during provider setup and storage happens before cookie redemption',async()=>{
 for(const options of [{cancelDuringProvider:true},{failProvider:true},{failStorage:true}]){
  const f=fixture(options);await f.controller.open();assert.equal(f.complete.length,0,JSON.stringify(options));assert.equal(f.activations.length,0);
 }
});

test('QR preparation uses wallet-unknown referral context and preserves the server app URL',async()=>{
 const context={referralCode:'FND-AAAAAAAA',referralSource:'telegram'},f=fixture({referralContext:context,v3:true});
 await f.controller.open();
 assert.deepEqual(f.contextWallets,[null]);
 assert.deepEqual(f.calls.find(call=>call.path.endsWith('/combined/prepare')).options.body,{kind:'phantom-connect',...context});
 assert.equal(f.requestedAppUrl,f.challenge.appUrl);
 assert.equal(f.complete.length,1);assert.equal(f.activations[0][2].interactiveSignIn,false);
 assert.equal(f.calls.some(call=>call.path.includes('/next/')||call.options?.body?.signRequest),false);
});

test('noninteractive QR connection does not inspect referral context or prepare combined sign-in',async()=>{
 const f=fixture();await f.controller.open({interactiveSignIn:false});
 assert.equal(f.contextWallets,undefined);assert.equal(f.calls.some(call=>call.path.endsWith('/combined/prepare')),false);
 assert.equal(f.complete.length,0);assert.equal(f.activations[0][2].interactiveSignIn,false);
});

test('QR caches matching verified referral display state before wallet activation without another approval',async()=>{
 const display={registration:{wallet:String(wallet.publicKey),code:'FND-AAAAAAAA'},attribution:null},f=fixture({walletReferral:display,v3:true});
 await f.controller.open();assert.equal(f.cached.address,String(wallet.publicKey));assert.equal(f.cached.data.walletReferral,display);assert.equal(f.complete.length,1);assert.equal(f.activations.length,1);
 assert.equal(f.calls.some(call=>call.path.includes('/next/')||call.options?.body?.signRequest),false);
});
