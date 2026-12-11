import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { createWalletConnectController } from '../src/app/controllers/wallet-connect.js';
import { createWalletSessionController } from '../src/app/controllers/wallet-session.js';
import { connectWalletProvider, selectRememberedWalletProvider, walletAddress } from '../wallet-core.js';

const publicKey = Keypair.fromSeed(new Uint8Array(32).fill(44)).publicKey;
const origin = 'https://funded.vip';
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
function fixture(t) {
  const previousWindow = globalThis.window;
  globalThis.window = { location:{ origin } };
  t.after(() => { globalThis.window = previousWindow; });
  const notices = [], verified = [], events = new Map();
  const noOp = () => {};
  const provider = { isPhantom:true, isConnected:false, publicKey:null,
    signTransaction:async () => {}, on:(name, handler) => events.set(name, handler),
    connect:async () => { assert.fail('Interactive SIWS must not start another connection request.'); },
  };
  globalThis.window.phantom = { solana:provider };
  const expiresAt = Date.now() + 60000;
  const state = { APP_CLUSTER:'devnet', wallet:null, walletVersion:0, walletConnectRequest:0,
    observedWalletProviders:new WeakSet(), disconnectingWalletProviders:new WeakSet(),
    walletAddress, connectWalletProvider, selectRememberedWalletProvider,
    chooseWallet:async () => ({ provider }), getProvider:() => provider,
    setLaunchStatus:noOp, showToast:message => notices.push(message),
    restoreCoinChatSession:noOp, refreshReferralClaims:noOp,
    ensureReferralSession:async () => {}, watchlistSync:{ identity:() => null },
    restoreWalletFavorites:noOp, refreshPortfolioHoldings:noOp, refreshTradeBalances:noOp, renderTradeBalances:noOp,
    queueTradeQuote:noOp,
    walletSignIn:{ logout:async () => {}, completeCombined:async (body, { assertCurrent }) => {
      assertCurrent(); verified.push(body);
      return { authenticated:true, wallet:String(publicKey), expiresAt };
    } },
    apiRequest:async () => ({ available:true, data:{ kind:'siws', challengeId:'D'.repeat(43),
      origin, cluster:'devnet', expiresAt, input:{ domain:'funded.vip', uri:origin + '/',
        version:'1', chainId:'solana:devnet', statement:'Sign in', nonce:'a'.repeat(48),
        issuedAt:new Date().toISOString(), expirationTime:new Date(expiresAt).toISOString() } } }),
  };
  Object.assign(state, createWalletSessionController(state), createWalletConnectController(state));
  // Replace unrelated DOM rendering and persistence, retaining real connection/session behavior.
  state.resetWalletDependentViews = noOp;
  state.setWalletState = noOp;
  state.injectedWalletProviders = () => [{ id:'phantom', provider }];
  state.rememberedWalletProviderId = () => null;
  state.wasWalletManuallyDisconnected = () => Boolean(state.walletDisconnectRequested);
  state.allowWalletReconnect = () => { state.walletDisconnectRequested = false; };
  state.saveWalletPreference = noOp;
  return { state, provider, notices, verified, events };
}
function output(provider) {
  provider.isConnected = true;
  provider.publicKey = publicKey;
  return { account:{ address:String(publicKey), publicKey:publicKey.toBytes() },
    signedMessage:new Uint8Array([1]), signature:new Uint8Array(64) };
}

test('returning focus during wallet approval does not cancel combined sign-in', async t => {
  const f = fixture(t);
  f.provider.signIn = async () => {
    const result = output(f.provider);
    f.state.reconcileWalletState();
    return result;
  };
  await f.state.connectWallet();
  assert.equal(f.verified.length, 1, 'The approved proof must reach verification.');
  assert.equal(f.state.wallet, f.provider);
  assert.equal(f.state.connectedWalletAddress, String(publicKey));
  assert.deepEqual(f.notices, []);
});

test('late passive Phantom discovery cannot supersede an interactive connection', async t => {
  const f = fixture(t), discovered = deferred(), signing = deferred(), finish = deferred();
  f.state.waitForPhantomProvider = () => discovered.promise;
  const restoring = f.state.restoreTrustedPhantomWallet();
  f.provider.signIn = async () => {
    signing.resolve();
    await finish.promise;
    return output(f.provider);
  };
  const connecting = f.state.connectWallet();
  await signing.promise;
  discovered.resolve(f.provider);
  assert.equal(await restoring, false);
  finish.resolve();
  await connecting;
  assert.equal(f.verified.length, 1, 'Passive discovery must leave explicit approval current.');
  assert.equal(f.state.wallet, f.provider);
  assert.deepEqual(f.notices, []);
});

test('an earlier Phantom restore event cannot cancel explicit approval in another wallet', async t => {
  const f = fixture(t), restoringStarted = deferred(), restored = deferred();
  const signing = deferred(), finish = deferred();
  f.provider.connect = async options => {
    assert.deepEqual(options, { onlyIfTrusted:true });
    restoringStarted.resolve();
    await restored.promise;
    output(f.provider);
    f.events.get('connect')();
    return { publicKey };
  };
  const restoring = f.state.restoreTrustedPhantomWallet();
  await restoringStarted.promise;
  const selected = { isConnected:false, publicKey:null, signTransaction:async () => {},
    signIn:async () => { signing.resolve(); await finish.promise; return output(selected); } };
  f.state.chooseWallet = async () => ({ provider:selected });
  const connecting = f.state.connectWallet();
  await signing.promise;
  restored.resolve();
  assert.equal(await restoring, false);
  finish.resolve();
  await connecting;
  assert.equal(f.verified.length, 1);
  assert.equal(f.state.wallet, selected);
  assert.equal(f.state.walletConnectPendingProvider, null);
  assert.deepEqual(f.notices, []);
});

test('manual disconnect still cancels a pending combined wallet approval', async t => {
  const f = fixture(t), signing = deferred(), finish = deferred();
  f.provider.signIn = async () => { signing.resolve(); await finish.promise; return output(f.provider); };
  const connecting = f.state.connectWallet();
  await signing.promise;
  await f.state.disconnectWallet();
  finish.resolve();
  await connecting;
  assert.equal(f.verified.length, 0);
  assert.equal(f.state.wallet, null);
  assert.equal(f.state.walletConnectPendingProvider, null);
  assert.equal(f.state.wasWalletManuallyDisconnected(), true);
});

test('cancelled explicit approval releases passive wallet reconciliation', async t => {
  const f = fixture(t);
  f.provider.signIn = async () => { throw Object.assign(new Error('Cancelled'), { code:4001 }); };
  await f.state.connectWallet();
  assert.equal(f.state.walletConnectPendingProvider, null);
  assert.equal(f.state.wallet, null);
  output(f.provider);
  f.state.reconcileWalletState();
  assert.equal(f.state.wallet, f.provider, 'Focus can restore a subsequently connected provider.');
});

for (const failure of ['rejection', 'timeout']) {
  test(`passive restore ${failure} allows a later explicit reconnect`, async t => {
    const f = fixture(t);
    f.provider.connect = failure === 'timeout' ? () => new Promise(() => {}) : async () => {
      throw Object.assign(new Error('Not trusted'), { code:4001 });
    };
    assert.equal(await f.state.restoreTrustedPhantomWallet(), false);
    assert.equal(f.state.walletConnectPendingProvider, undefined);
    f.provider.signIn = async () => output(f.provider);
    await f.state.connectWallet();
    assert.equal(f.verified.length, 1);
    assert.equal(f.state.wallet, f.provider);
    assert.equal(f.state.walletConnectPendingProvider, null);
    assert.deepEqual(f.notices, []);
  });
}
