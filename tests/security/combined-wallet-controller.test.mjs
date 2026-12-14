import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createWalletConnectController} from '../../src/app/controllers/wallet-connect.js';
import {connectWalletProvider,walletAddress} from '../../wallet-core.js';
import {walletSignInReferralContext} from '../../src/features/referrals/signin-context.js';
const pub=Keypair.fromSeed(new Uint8Array(32).fill(44)).publicKey;
function fixture({capable=true,cancel=false}={}){
 const expiresAt=Date.now()+300000;const f={signIns:0,connects:0,messages:0,activations:[],calls:[],requestOptions:[],contextWallets:[],notices:[]};
 const provider={isConnected:false,publicKey:null,signTransaction:async()=>{},signMessage:async()=>{f.messages++;throw Error('Unexpected second signature');},connect:async()=>{f.connects++;provider.isConnected=true;provider.publicKey=pub;return{publicKey:pub};}};
 const activate=()=>{provider.isConnected=true;provider.publicKey=pub;};
 const state={APP_CLUSTER:'devnet',APP_MAINNET_READ_ONLY:false,walletConnectRequest:0,wallet:null,DEV_MODE:false,chooseWallet:async()=>({provider}),injectedWalletProviders:()=>[],rememberedWalletProviderId:()=>null,
  getProvider:()=>provider,connectWalletProvider,walletAddress,allowWalletReconnect(){},activateWallet:(p,msg,opts)=>f.activations.push({provider:p,opts}),setLaunchStatus(){},showToast:m=>f.notices.push(m),setWalletState(){}};
 state.getWalletSignInReferralContext=wallet=>{f.contextWallets.push(wallet);return walletSignInReferralContext({wallet,search:window.location.search,attribution:f.attribution});};
 state.apiRequest=async(path,options)=>{f.calls.push(path);f.requestOptions.push({path,options});if(path.endsWith('/combined/prepare'))return{available:true,data:{kind:'siws',challengeId:'D'.repeat(43),origin:'https://funded.vip',cluster:'devnet',expiresAt,input:{domain:'funded.vip',uri:'https://funded.vip/',version:'1',chainId:'solana:devnet',statement:'Sign in',nonce:'a'.repeat(48),issuedAt:new Date().toISOString(),expirationTime:new Date(expiresAt).toISOString()}}};return{available:true,data:{authenticated:false}};};
 state.walletSignIn={completeCombined:async(body,{assertCurrent})=>{assertCurrent();return{authenticated:true,wallet:String(pub),expiresAt:Date.now()+3600000};}};
 if(capable)provider.signIn=async()=>{f.signIns++;assert.equal(state.walletConnectPendingProvider,provider);if(cancel)throw Object.assign(Error('Cancelled'),{code:4001});activate();return{account:{address:String(pub),publicKey:pub.toBytes()},signedMessage:new Uint8Array([1]),signature:new Uint8Array(64)};};
 f.state=state;f.provider=provider;f.controller=createWalletConnectController(state);return f;
}
const previousWindow=globalThis.window;
test('wallet controller combines an explicit connection and sign-in without separate connect or message calls',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};try{const f=fixture();await f.controller.connectWallet();assert.equal(f.signIns,1);assert.equal(f.connects,0);assert.equal(f.messages,0);assert.equal(f.activations.length,1);assert.equal(f.activations[0].opts.interactiveSignIn,false);assert.equal(f.activations[0].opts.verifiedSignIn,String(pub));assert.equal(f.state.walletConnectPendingProvider,null);}finally{globalThis.window=previousWindow;}
});
test('raw Phantom approval activates its returned address only after backend verification',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};
 try {
  const f=fixture();let verified=false;
  f.provider.isPhantom=true;
  f.provider.signIn=async()=>{f.signIns++;f.provider.isConnected=true;f.provider.publicKey=pub;return{address:pub,signedMessage:new Uint8Array([1]),signature:new Uint8Array(64)};};
  f.state.walletSignIn.completeCombined=async(body,{assertCurrent})=>{assertCurrent();assert.equal(body.wallet,String(pub));assert.equal(f.activations.length,0);verified=true;return{authenticated:true,wallet:String(pub),expiresAt:Date.now()+3600000};};
  const activate=f.state.activateWallet;
  f.state.activateWallet=(provider,message,options)=>{assert.equal(verified,true);assert.equal(walletAddress(provider),String(pub));activate(provider,message,options);};
  await f.controller.connectWallet();
  assert.equal(f.signIns,1);assert.equal(f.connects,0);assert.equal(f.messages,0);
  assert.equal(f.activations.length,1);assert.equal(f.activations[0].provider,f.provider);
  assert.equal(f.activations[0].opts.verifiedSignIn,String(pub));
  assert.equal(f.activations[0].opts.interactiveSignIn,false);
  assert.equal(f.state.walletConnectPendingProvider,null);assert.deepEqual(f.notices,[]);
 } finally {globalThis.window=previousWindow;}
});

test('unsupported combined wallet connects once and does not automatically request website sign-in',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};try{const f=fixture({capable:false});await f.controller.connectWallet();assert.equal(f.connects,1);assert.equal(f.messages,0);assert.equal(f.activations[0].opts.interactiveSignIn,false);assert(!f.activations[0].opts.verifiedSignIn);}finally{globalThis.window=previousWindow;}
});
test('cancelled combined wallet approval never falls through to another wallet prompt',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};try{const f=fixture({cancel:true});await f.controller.connectWallet();assert.equal(f.signIns,1);assert.equal(f.connects,0);assert.equal(f.messages,0);assert.equal(f.activations.length,0);assert.equal(f.state.walletConnectPendingProvider,null);}finally{globalThis.window=previousWindow;}
});
test('account-change events do not race an explicitly pending combined connection',()=>{
 const f=fixture();f.state.wallet=f.provider;f.provider.publicKey=pub;f.state.walletConnectPendingProvider=f.provider;f.controller.handleAccountChanged(f.provider,pub);assert.equal(f.activations.length,0);
});

test('desktop preparation selects context only for its known wallet and excludes stale disconnected identities',async()=>{
 globalThis.window={location:{origin:'https://funded.vip',search:''}};
 try {
  for(const known of [false,true]){
   const f=fixture();f.attribution={code:'FND-AAAAAAAA',source:'x',wallet:String(pub)};
   f.provider.publicKey=pub;f.provider.isConnected=known;
   await f.controller.connectWallet();
   assert.deepEqual(f.contextWallets,[known?String(pub):null]);
   assert.deepEqual(f.requestOptions.find(call=>call.path.endsWith('/combined/prepare')).options.body,
    {kind:'siws',referralCode:known?'FND-AAAAAAAA':null,referralSource:known?'x':null});
   assert.equal(f.signIns,1);assert.equal(f.connects,0);assert.equal(f.messages,0);
  }
 }finally{globalThis.window=previousWindow;}
});

test('passive and unsupported desktop connections do not inspect invite context',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};
 try{
  for(const [capable,interactiveSignIn]of[[true,false],[false,true]]){const f=fixture({capable});await f.controller.connectWallet({interactiveSignIn});assert.deepEqual(f.contextWallets,[]);assert.equal(f.connects,1);assert.equal(f.signIns,0);}
 }finally{globalThis.window=previousWindow;}
});

test('desktop connection passes verified referral display state before activating the wallet',async()=>{
 globalThis.window={location:{origin:'https://funded.vip'}};
 try{
  const f=fixture(),display={registration:{wallet:String(pub),code:'FND-AAAAAAAA'},attribution:null},complete=f.state.walletSignIn.completeCombined;let cached=0;
  f.state.walletSignIn.completeCombined=async(...args)=>({...await complete(...args),walletReferral:display});
  f.state.acceptWalletReferralState=(data,wallet)=>{cached++;assert.equal(f.activations.length,0);assert.equal(wallet,String(pub));assert.equal(data.wallet,wallet);assert.equal(data.walletReferral,display);};
  await f.controller.connectWallet();assert.equal(cached,1);assert.equal(f.signIns,1);assert.equal(f.activations.length,1);
 }finally{globalThis.window=previousWindow;}
});

