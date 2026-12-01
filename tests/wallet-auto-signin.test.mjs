import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalletSessionController} from '../src/app/controllers/wallet-session.js';
import {createWalletSignIn} from '../wallet-signin.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({restored=false,reject=false,readOnly=false}={}) {
  const requests=[],messages=[],notices=[],events=new Map();
  const provider={isConnected:true,readOnly,publicKey:{toBase58:()=> 'fixture-wallet'},
    on:(name,callback)=>events.set(name,callback),
    signMessage:async bytes=>{messages.push(new TextDecoder().decode(bytes));if(reject)throw Object.assign(Error('Cancelled'),{code:4001});return new Uint8Array([1]);}};
  const noOp=()=>{},state={wallet:null,walletVersion:0,walletConnectRequest:0,observedWalletProviders:new WeakSet(),
    walletAddress:p=>p?.publicKey?.toBase58(),wasWalletManuallyDisconnected:()=>false,
    resetWalletDependentViews:noOp,restoreCoinChatSession:noOp,injectedWalletProviders:()=>[],setWalletState:noOp,
    watchlistSync:{identity:()=>null},restoreWalletFavorites:noOp,refreshPortfolioHoldings:noOp,
    refreshTradeBalances:noOp,queueTradeQuote:noOp,refreshReferralClaims:noOp,showToast:text=>notices.push(text)};
  const controller=createWalletSessionController(state);Object.assign(state,controller);
  // Keep this test focused on connection/session behavior, not unrelated DOM rendering.
  state.resetWalletDependentViews=noOp;state.setWalletState=noOp;
  state.injectedWalletProviders=()=>[];state.wasWalletManuallyDisconnected=()=>false;
  state.walletSignIn=createWalletSignIn({assertCurrent:controller.assertWalletSessionCurrent,encodeSignature:()=> 'fixture-signature',
    request:async(path,options)=>{requests.push({path,options});
      if(path.endsWith('/prepare'))return {available:true,data:{statement:'Free fixture wallet sign-in',challengeId:'fixture-challenge'}};
      return {available:true,data:{authenticated:restored||path.endsWith('/verify'),wallet:'fixture-wallet',expiresAt:Date.now()+60000}};}});
  state.ensureReferralSession=(session,options)=>state.walletSignIn.ensure(session,options);
  return {state,controller,provider,requests,messages,notices,events};
}

test('passive provider connection probes ownership without automatically requesting a signature',async()=>{
  const f=fixture();f.controller.observeWalletProvider(f.provider);f.events.get('connect')();await flush();await flush();
  assert.equal(f.state.wallet,f.provider);assert.equal(f.messages.length,0);
  assert.deepEqual(f.requests.map(r=>r.path),['/api/referrals/session']);
  f.controller.activateWallet(f.provider,'Sign in requested',{interactiveSignIn:true});await flush();await flush();assert.equal(f.messages.length,1,'an explicit later sign-in may request ownership once');
});

test('restored wallet checks an existing server session without another signature',async()=>{
  const f=fixture({restored:true});f.controller.activateWallet(f.provider);await flush();
  assert.deepEqual(f.requests.map(r=>r.path),['/api/referrals/session']);assert.equal(f.messages.length,0);
});

test('cancelled free sign-in leaves the wallet connected and submits no proof',async()=>{
  const f=fixture({reject:true});f.controller.activateWallet(f.provider,'Sign in requested',{interactiveSignIn:true});await flush();await flush();
  assert.equal(f.state.wallet,f.provider);assert.equal(f.requests.some(r=>r.path.endsWith('/verify')),false);
  assert.deepEqual(f.notices,['Sign-in cancelled. Your wallet remains connected.']);
});

test('read-only wallet and explicit opt-out never request a sign-in message',async()=>{
  for(const readOnly of [false,true]){const f=fixture({readOnly});f.controller.activateWallet(f.provider,'Wallet connected',{interactiveSignIn:readOnly});await flush();assert.equal(f.requests.some(r=>r.path.endsWith('/prepare')),false);assert.equal(f.messages.length,0);}
});


test('provider connect events are suppressed during a combined connection request',async()=>{
 const f=fixture();f.state.walletConnectPendingProvider=f.provider;f.controller.observeWalletProvider(f.provider);f.events.get('connect')();await flush();
 assert.equal(f.state.wallet,null);assert.equal(f.messages.length,0);assert.equal(f.requests.length,0);
});

test('a verified combined wallet switch does not queue a logout that clears the new cookie',async()=>{
 const f=fixture();f.state.connectedWalletAddress='previous-wallet';let logouts=0;f.state.walletSignIn.logout=async()=>{logouts++;};
 f.controller.activateWallet(f.provider,'Wallet connected',{interactiveSignIn:false,verifiedSignIn:'fixture-wallet'});await flush();
 assert.equal(logouts,0);assert.equal(f.messages.length,0);assert.equal(f.state.connectedWalletAddress,'fixture-wallet');
});


test('default wallet activation never requests an ownership signature automatically',async()=>{
 const f=fixture();f.controller.activateWallet(f.provider);await flush();await flush();assert.equal(f.messages.length,0);assert.equal(f.requests.some(r=>r.path.endsWith('/prepare')),false);
});
