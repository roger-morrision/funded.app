import test from 'node:test';
import assert from 'node:assert/strict';
import { createReferralsController } from '../src/app/controllers/referrals.js';
import { normalizeReferralCode, captureFirstTouch, bindReferralAttribution } from '../referral-program.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  const saved = new Map(), requests = [], node = { replaceChildren() {} };
  const globals = { localStorage:globalThis.localStorage, window:globalThis.window, document:globalThis.document };
  globalThis.localStorage = { getItem:key => saved.get(key) ?? null, setItem:(key,value) => saved.set(key,value), removeItem:key => saved.delete(key) };
  globalThis.window = { location:{ search:'?ref=FND-AAAAAAAA&src=copy', protocol:'https:' }, dispatchEvent() {} };
  globalThis.document = { querySelector:key => ['#referral-command-center','#referral-claim-center'].includes(key) ? node : null,
    querySelectorAll:() => [], documentElement:{ dataset:{} }, body:{ classList:{ contains:() => false } } };
  const cookies = new Map(), cookieWrites = [];
  Object.defineProperty(globalThis.document,'cookie',{ get:() => [...cookies].map(([key,value]) => `${key}=${value}`).join('; '),
    set:value => { cookieWrites.push(value); const [pair] = value.split(';'), at = pair.indexOf('=');
      if (/Max-Age=0(?:;|$)/i.test(value)) cookies.delete(pair.slice(0,at)); else cookies.set(pair.slice(0,at),pair.slice(at+1)); } });
  t.after(() => { for (const [key,value] of Object.entries(globals)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  const state = { APP_REFERRAL_KEY:'attribution', REFERRAL_SERVER_KEY_PREFIX:'server.', connectedWalletAddress:null,
    normalizeReferralCode, captureFirstTouch, bindReferralAttribution, getReferralCode:() => '',
    captureWalletSession:() => state.connectedWalletAddress ? { address:state.connectedWalletAddress, version:1 } : null,
    assertWalletSessionCurrent:session => assert.equal(session.address,state.connectedWalletAddress),
    isWalletSessionCurrent:session => session.address === state.connectedWalletAddress,
    walletSignIn:{ ensure:async () => true }, restoreWalletFavorites() {}, updateTokenChatComposerState() {},
    renderShareInsights() {}, apiRequest:async (path, options) => {
      requests.push({ path, options });
      if (path.endsWith('/prepare')) return { available:true, data:{ challengeId:'challenge' } };
      if (path.endsWith('/attribution/verify')) {
        const prepared = requests.findLast(row => row.path.endsWith('/attribution/prepare')).options.body;
        return { available:true, data:{ wallet:prepared.wallet, inviterCode:prepared.code, source:prepared.source, lock:'first-touch', status:'active' } };
      }
      if (path.includes('dashboard?')) return { available:true, data:{ wallet:state.connectedWalletAddress, referrer:null, referrals:[] } };
      return { available:true, data:{ claims:[] } };
    } };
  Object.assign(state,createReferralsController(state));
  state.getReferralCode = () => '';
  state.renderReferralClaimPrompt = state.renderReferralActivityEmpty = state.renderReferralLedgerEmpty = () => {};
  return { state, saved, requests, cookies, cookieWrites };
}

test('invite cookie survives navigation and reload before connecting a wallet', async t => {
  const { state, saved, requests, cookies, cookieWrites } = fixture(t);
  state.captureAppReferral();
  assert.equal(cookies.size,1);
  assert.match(cookieWrites[0],/Path=\/;.*Max-Age=2592000;.*SameSite=Lax;.*Secure/);
  // Navigate without a referral query and reload with only the cookie available.
  window.location.search = '';
  saved.clear();
  Object.assign(state,createReferralsController(state)); state.getReferralCode = () => '';
  assert.equal(state.captureAppReferral().code,'FND-AAAAAAAA');
  window.location.search = '?ref=FND-BBBBBBBB';
  assert.equal(state.captureAppReferral().code,'FND-AAAAAAAA','first touch must survive later invite links');
  state.connectedWalletAddress = 'later-wallet';
  state.bindAppReferralToWallet();
  await flush(); await flush();
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,true);
  assert.ok(requests.some(row => row.path.endsWith('/attribution/prepare') && row.options.body.wallet === 'later-wallet' && row.options.body.code === 'FND-AAAAAAAA'));
});

test('cookies preserve pending referrals when local storage is unavailable', async t => {
  const { state, requests } = fixture(t);
  globalThis.localStorage = { getItem() { throw Error('Blocked'); }, setItem() { throw Error('Blocked'); }, removeItem() { throw Error('Blocked'); } };
  state.captureAppReferral();
  window.location.search = '';
  assert.equal(state.getAppReferralAttribution()?.code,'FND-AAAAAAAA');
  state.connectedWalletAddress = 'later-wallet';
  state.bindAppReferralToWallet();
  await flush(); await flush();
  assert.ok(requests.some(row => row.path.endsWith('/attribution/verify')));
});

test('opening an invite after disconnect binds it to the new wallet and verifies it', async t => {
  const { state, saved, requests } = fixture(t);
  saved.set('attribution',JSON.stringify({ code:'FND-BBBBBBBB', wallet:'old-wallet', serverVerified:true }));
  state.captureAppReferral();
  state.connectedWalletAddress = 'new-wallet';
  state.bindAppReferralToWallet();
  await flush(); await flush();
  assert.equal(JSON.parse(saved.get('attribution')).wallet,'new-wallet');
  assert.equal(JSON.parse(saved.get('attribution')).code,'FND-AAAAAAAA');
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,true);
  assert.equal(requests.filter(row => row.path.endsWith('/attribution/verify')).length,1);
});

test('simultaneous wallet binding and sign-in share one attribution verification', async t => {
  const { state, saved, requests } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet' }));
  saved.set('server.new-wallet',JSON.stringify({ code:'FND-BBBBBBBB' }));
  // Session establishment starts another background sync while binding is syncing.
  state.updateReferralLink = () => {};
  const request = state.apiRequest;
  state.apiRequest = async (path, options) => path.includes('/registration/')
    ? { available:true, data:{ challengeId:'registration', code:'FND-BBBBBBBB' } } : request(path,options);
  await state.syncServerReferralState({ register:false });
  await flush(); await flush();
  assert.equal(requests.filter(row => row.path.endsWith('/attribution/verify')).length,1);
});

test('sign-in context never carries another or unknown wallet bound invite', t => {
  const { state, saved } = fixture(t);
  window.location.search = '';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'old-wallet', source:'x' }));
  for (const wallet of [undefined, null, 'new-wallet']) assert.deepEqual(state.getWalletSignInReferralContext(wallet), { referralCode:null, referralSource:null });
  assert.deepEqual(state.getWalletSignInReferralContext('old-wallet'), { referralCode:'FND-AAAAAAAA', referralSource:'x' });
  window.location.search = '?ref=FND-BBBBBBBB&src=telegram';
  assert.deepEqual(state.getWalletSignInReferralContext(null), { referralCode:'FND-BBBBBBBB', referralSource:'telegram' });
  assert.deepEqual(state.getWalletSignInReferralContext('old-wallet'), { referralCode:'FND-AAAAAAAA', referralSource:'x' });
});

test('legacy attribution verification rejects another wallet or malformed locked choice', async t => {
  const { state, saved } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  const original = { code:'FND-AAAAAAAA', wallet:'new-wallet' };
  const request = state.apiRequest;
  for (const data of [{ wallet:'other-wallet', inviterCode:'FND-AAAAAAAA', lock:'first-touch' },
    { wallet:'new-wallet', inviterCode:'bad', lock:'first-touch' }, { wallet:'new-wallet', inviterCode:'FND-BBBBBBBB' }]) {
    saved.set('attribution',JSON.stringify(original));
    state.apiRequest = async (path,options) => path.endsWith('/attribution/verify') ? { available:true, data } : request(path,options);
    await assert.rejects(state.syncServerReferralState({ register:false }));
    assert.deepEqual(JSON.parse(saved.get('attribution')),original);
  }
});

test('legacy attribution verification reconciles a different server locked first touch', async t => {
  const { state, saved } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet', source:'x' }));
  const request = state.apiRequest;
  const actual = { wallet:'new-wallet', inviterCode:'FND-BBBBBBBB', source:'telegram', lock:'first-touch', status:'active' };
  state.apiRequest = async (path,options) => path.endsWith('/attribution/verify') ? { available:true, data:actual } : request(path,options);
  await state.syncServerReferralState({ register:false });
  const savedActual = JSON.parse(saved.get('attribution'));
  assert.equal(savedActual.code,'FND-BBBBBBBB');
  assert.equal(savedActual.directInviterCode,'FND-BBBBBBBB');
  assert.equal(savedActual.source,'telegram');
  assert.equal(savedActual.serverVerified,true);
});

test('a changed local choice is never marked verified by a stale attribution response', async t => {
  const { state, saved } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet' }));
  const request = state.apiRequest;
  state.apiRequest = async (path,options) => {
    if (path.endsWith('/attribution/verify')) saved.set('attribution',JSON.stringify({ code:'FND-BBBBBBBB', wallet:'new-wallet' }));
    return request(path,options);
  };
  await state.syncServerReferralState({ register:false });
  assert.deepEqual(JSON.parse(saved.get('attribution')), { code:'FND-BBBBBBBB', wallet:'new-wallet' });
});

test('private session projection hydrates the invite and actual first touch without legacy graph writes',async t=>{
  const {state,saved,requests}=fixture(t),wallet='11111111111111111111111111111111';state.connectedWalletAddress=wallet;
  const data={authenticated:true,wallet,walletReferral:{registration:{wallet,code:'FND-AAAAAAAA',createdAt:new Date().toISOString()},attribution:{wallet,inviterWallet:null,inviterCode:null,capturedAt:new Date().toISOString(),lock:'first-touch',status:'active',lockedNone:true}}};
  state.apiRequest=async(path,options)=>{requests.push({path,options});if(path==='/api/referrals/session')return{available:true,data};assert.fail('Private session attempted legacy graph write: '+path);};
  await Promise.all([state.syncServerReferralState(),state.syncServerReferralState()]);
  assert.equal(requests.filter(row=>row.path==='/api/referrals/session').length,1);assert.equal(JSON.parse(saved.get('server.'+wallet)).code,'FND-AAAAAAAA');assert.equal(state.registeredShareCode(),'FND-AAAAAAAA');
});

test('dashboard waits for referral verification before reading the saved relationship', async t => {
  const { state, saved, requests } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet' }));
  let finish;
  const verified = new Promise(resolve => { finish = resolve; });
  state.ensureReferralSession = async () => true;
  const request = state.apiRequest;
  state.apiRequest = async (path, options) => {
    if (path.endsWith('/attribution/verify')) { await verified; }
    return request(path,options);
  };
  const refresh = state.refreshReferralClaims();
  await flush();
  const readBeforeVerified = requests.some(row => row.path.includes('dashboard?'));
  finish(); await refresh;
  assert.equal(readBeforeVerified,false,'dashboard must not read before attribution is committed');
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,true);
});

test('share kit hides unregistered invite codes until activation completes', async t => {
  const { mountReferralKit } = await import('../src/features/growth/referral-kit.js');
  const prior = globalThis.MutationObserver;
  let sync, slot;
  globalThis.MutationObserver = class { constructor(callback) { sync = callback; } observe() {} };
  t.after(() => { if (prior === undefined) delete globalThis.MutationObserver; else globalThis.MutationObserver = prior; });
  const link = { textContent:'https://richpad.fun/?ref=FND-AAAAAAAA', dataset:{} };
  const panel = { querySelector:() => link, append:node => { slot = node; } };
  const document = { querySelector:() => panel, getElementById:() => null,
    createElement:() => ({ append() {}, replaceChildren() {}, addEventListener() {} }) };
  mountReferralKit(document);
  assert.equal(slot.hidden,true,'an unregistered code must not be copied or shared');
  link.dataset.referralRegistered = 'true'; sync();
  assert.equal(slot.hidden,false);
  link.dataset.referralRegistered = 'false'; sync();
  assert.equal(slot.hidden,true,'switching to an unregistered wallet hides the previous kit');
});

test('failed storage remains pending and can be retried without a reconnect', async t => {
  const { state, saved, requests } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet' }));
  state.ensureReferralSession = async () => true;
  const request = state.apiRequest;
  state.apiRequest = async (path,options) => path.endsWith('/attribution/verify') ? { available:false } : request(path,options);
  await assert.rejects(state.syncServerReferralState({ register:false }),/referral could not be saved/);
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,undefined);
  state.apiRequest = request;
  await state.refreshReferralClaims();
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,true);
  assert.equal(requests.filter(row => row.path.endsWith('/attribution/prepare')).length,2);
});

test('an invalid pending invite does not hide an authenticated rewards dashboard', async t => {
  const { state, saved, requests } = fixture(t);
  state.connectedWalletAddress = 'new-wallet';
  saved.set('attribution',JSON.stringify({ code:'FND-AAAAAAAA', wallet:'new-wallet' }));
  state.ensureReferralSession = async () => true;
  const request = state.apiRequest;
  state.apiRequest = async (path,options) => {
    if (path.endsWith('/attribution/prepare')) throw new Error('Referral code is not registered.');
    return request(path,options);
  };
  await state.refreshReferralClaims();
  assert.ok(requests.some(row => row.path.includes('/referral-claims?')));
  assert.ok(requests.some(row => row.path.includes('/referrals/dashboard?')));
  assert.equal(JSON.parse(saved.get('attribution')).serverVerified,undefined);
});
