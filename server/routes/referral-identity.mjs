import { allowedAuthOrigin, authCookie, cookieValue } from '../x-auth.mjs';
import { REFERRAL_SESSION_SECONDS } from '../referral-auth.mjs';
import { randomBytes } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { validateInput } from '../http-policy.mjs';
import { normalizeReferralCode } from '../../referral-program.js';
import { cleanShareSource } from '../share-visits.mjs';

// Called after the shared request policy, rate limit, and authorization checks.
// Return true only after sending a response; false lets the router continue.
export function createReferralIdentityRoutes({
  referralSession, body, walletKey, referralAuth, requestCookieUrl, store, id, referralChallengeStatement, walletSignature, referralCodeFromBytes,
  respond, adminJwt, solanaCluster,
}) {

  const json = (...args) => { respond(...args); return true; };
  return async function handleReferralIdentityRoutes(req, res, url, requestId) {
    if (req.method === 'POST' && referralAuth.requiresWalletReferralIdentity?.()
      && /^\/api\/referrals\/(session|registration|attribution)\/(prepare|verify)$/.test(url.pathname)) {
      return json(res, 503, {error:'Use the relation-bound wallet sign-in to establish first touch.',financialAdmission:false});
    }
    if (req.method === 'POST' && ['/api/referrals/session/combined/prepare', '/api/referrals/session/combined/verify'].includes(url.pathname)) {
      res.setHeader('cache-control', 'no-store');
      if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error:'Start wallet sign-in from the app origin.' });
      let cookieUrl;
      try { cookieUrl = requestCookieUrl(req); } catch { return json(res, 403, { error:'Wallet sign-in origin is unavailable.' }); }
      const origin = String(req.headers.origin);
      const input = await body(req);
      if (url.pathname.endsWith('/prepare')) {
        if (!['siws', 'phantom-connect'].includes(input?.kind)) return json(res, 400, { error:'Unsupported combined sign-in kind.' });
        try { return json(res, 200, await referralAuth.prepareCombined(input.kind, origin, solanaCluster,
          {referralCode:input.referralCode ?? null,referralSource:input.referralSource ?? null})); }
        catch {
          console.error(JSON.stringify({ event:'combined_session_preparation_failure', requestId }));
          return json(res, 503, { error:'Wallet sign-in is temporarily unavailable.' });
        }
      }
      let verified;
      try { verified = await referralAuth.verifyCombined(input, origin, solanaCluster); }
      catch { return json(res, 503, {error:'Private wallet sign-in is temporarily unavailable.',financialAdmission:false}); }
      if (!verified) return json(res, 401, { error:'Wallet sign-in approval is invalid or expired.' });
      const secure = new URL(cookieUrl).protocol === 'https:';
      const admin = adminJwt?.issue(verified.wallet);
      res.setHeader('set-cookie', [authCookie('funded_referral_session', verified.token, REFERRAL_SESSION_SECONDS, cookieUrl),
        ...(adminJwt ? [admin ? adminJwt.cookie(admin.token, Math.min(REFERRAL_SESSION_SECONDS, Math.floor((admin.expiresAt - Date.now()) / 1000)), secure) : adminJwt.cookie('', 0, secure)] : [])]);
      return json(res, 200, { authenticated:true, wallet:verified.wallet, expiresAt:verified.expiresAt, admin:Boolean(admin),
        ...(verified.walletReferral ? {walletReferral:verified.walletReferral} : {}) });
    }
    // Admin status comes only from the server-verified admin JWT cookie.
    if (req.method === 'GET' && url.pathname === '/api/auth/admin') {
      res.setHeader('cache-control', 'no-store');
      const admin = adminJwt?.read(req);
      if (admin) return json(res, 200, { admin:true, wallet:admin.wallet, expiresAt:admin.expiresAt });
      // A still-valid wallet sign-in (signed message) for an admin wallet gets its
      // admin cookie back, e.g. after that cookie expired or was never set while
      // the wallet session stayed signed in. Never outlives the wallet session.
      const session = adminJwt ? await referralSession(req).catch(() => null) : null;
      const sessionEnds = Number(session?.expiresAt ?? (Number.isFinite(session?.createdAt) ? session.createdAt + REFERRAL_SESSION_SECONDS * 1000 : NaN));
      const issued = session?.wallet && sessionEnds > Date.now() + 5000 ? adminJwt.issue(session.wallet) : null;
      if (!issued) return json(res, 401, { admin:false, error:'Sign in with an administrator wallet.' });
      let secure = true;
      try { secure = new URL(requestCookieUrl(req)).protocol === 'https:'; } catch {}
      const seconds = Math.max(1, Math.floor((Math.min(issued.expiresAt, sessionEnds) - Date.now()) / 1000));
      res.setHeader('set-cookie', [adminJwt.cookie(issued.token, seconds, secure)]);
      return json(res, 200, { admin:true, wallet:issued.wallet, expiresAt:Math.min(issued.expiresAt, sessionEnds) });
    }
    if (req.method === 'GET' && url.pathname === '/api/referrals/session') {
      const session = await referralSession(req);
      res.setHeader('cache-control', 'no-store');
      const expiresAt = Number.isFinite(session?.expiresAt) ? session.expiresAt
        : Number.isFinite(session?.createdAt) ? session.createdAt + REFERRAL_SESSION_SECONDS * 1000 : undefined;
      let walletReferral;
      try { walletReferral = await referralAuth.walletReferralSessionState?.(session); }
      catch { return json(res, 503, {error:'Wallet referral display is temporarily unavailable.',financialAdmission:false}); }
      // Status probes are also used while signed out; that is a normal state.
      return session?.wallet ? json(res, 200, { authenticated:true, wallet:session.wallet, ...(expiresAt ? { expiresAt } : {}),
        ...(walletReferral ? {walletReferral} : {}) }) : json(res, 200, { authenticated:false });
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/session/prepare') {
      if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error:'Start referral access from the app origin.' });
      const input = await body(req);
      let wallet;
      try { wallet = walletKey(input.wallet); }
      catch { return json(res, 400, { error:'A valid wallet is required for referral access.' }); }
      try { return json(res, 200, await referralAuth.start(wallet)); }
      catch (error) {
        console.error(JSON.stringify({ event:'referral_session_preparation_failure', requestId }));
        return json(res, 503, { error:'Referral access is temporarily unavailable.' });
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/session/verify') {
      let cookieUrl;
      try { cookieUrl = requestCookieUrl(req); } catch (error) { return json(res, 403, { error:error.message }); }
      const input = await body(req);
      const verified = await referralAuth.verify(input.challengeId, input.wallet, input.signature);
      if (!verified) return json(res, 401, { error:'Referral access approval is invalid or expired.' });
      // An administrator wallet also receives the admin JWT (HttpOnly cookie);
      // any other wallet has a stale admin cookie cleared.
      const secure = new URL(cookieUrl).protocol === 'https:';
      const admin = adminJwt?.issue(verified.wallet);
      res.setHeader('set-cookie', [authCookie('funded_referral_session', verified.token, REFERRAL_SESSION_SECONDS, cookieUrl),
        ...(adminJwt ? [admin ? adminJwt.cookie(admin.token, Math.min(REFERRAL_SESSION_SECONDS, Math.floor((admin.expiresAt - Date.now()) / 1000)), secure) : adminJwt.cookie('', 0, secure)] : [])]);
      return json(res, 200, { authenticated:true, wallet:verified.wallet, expiresAt:verified.expiresAt, admin:Boolean(admin) });
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/session/logout') {
      let cookieUrl;
      try { cookieUrl = requestCookieUrl(req); } catch (error) { return json(res, 403, { error:error.message }); }
      await referralAuth.revoke(cookieValue(req, 'funded_referral_session'));
      await adminJwt?.revokeRequest(req);
      res.setHeader('set-cookie', [authCookie('funded_referral_session', '', 0, cookieUrl),
        ...(adminJwt ? [adminJwt.cookie('', 0, new URL(cookieUrl).protocol === 'https:')] : [])]);
      return json(res, 200, { authenticated:false });
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/registration/prepare') {
      const input = await body(req); const wallet = walletKey(input.wallet);
      const challenge = await store.update(state => {
        const item = { id: id('referral_registration'), action: 'registration', wallet, nonce: randomBytes(24).toString('hex'), expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), status: 'awaiting-signature' };
        state.referrals.challenges[item.id] = item; return item;
      });
      return json(res, 200, { challengeId: challenge.id, statement: referralChallengeStatement(challenge), expiresAt: challenge.expiresAt });
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/registration/verify') {
      const input = await body(req); const state = await store.read(); const challenge = state.referrals.challenges[String(input.challengeId || '')];
      if (!challenge || challenge.action !== 'registration' || challenge.status !== 'awaiting-signature' || Date.parse(challenge.expiresAt) < Date.now()) return json(res, 409, { error: 'Referral registration challenge is invalid or expired.' });
      const publicKey = new PublicKey(walletKey(input.wallet)); if (publicKey.toBase58() !== challenge.wallet) return json(res, 401, { error: 'Wallet does not match the registration challenge.' });
      if (input.useWalletSession === true) {
        if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error:'Use wallet sign-in from the app origin.' });
        const session = await referralSession(req);
        if (session?.wallet !== challenge.wallet) return json(res, 401, { error:'Sign in with this wallet before continuing.' });
      } else {
        const signature = walletSignature(input.signature); const message = new TextEncoder().encode(referralChallengeStatement(challenge));
        if (!nacl.sign.detached.verify(message, signature, publicKey.toBytes())) return json(res, 401, { error: 'Wallet signature is invalid.' });
      }
      const result = await store.update(current => {
        const existing = current.referrals.wallets[challenge.wallet]; if (existing) return existing;
        let code = referralCodeFromBytes(); while (current.referrals.codes[code]) code = referralCodeFromBytes();
        const record = { wallet: challenge.wallet, code, createdAt: new Date().toISOString() };
        current.referrals.codes[code] = record; current.referrals.wallets[challenge.wallet] = record; current.referrals.challenges[challenge.id] = { ...challenge, status: 'verified', verifiedAt: record.createdAt }; return record;
      });
      return json(res, 200, result);
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/attribution/prepare') {
      const input = await body(req); const wallet = walletKey(input.wallet); const code = validateInput(() => normalizeReferralCode(input.code));
      const state = await store.read(); const inviter = state.referrals.codes[code];
      if (!inviter) return json(res, 404, { error: 'Referral code is not registered.' });
      if (inviter.wallet === wallet) return json(res, 400, { error: 'Self-referral is not allowed.' });
      const challenge = await store.update(current => {
        const item = { id: id('referral_attribution'), action: 'attribution', wallet, code, source:cleanShareSource(input.source), inviterWallet: inviter.wallet, nonce: randomBytes(24).toString('hex'), expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), status: 'awaiting-signature' };
        current.referrals.challenges[item.id] = item; return item;
      });
      return json(res, 200, { challengeId: challenge.id, statement: referralChallengeStatement(challenge), expiresAt: challenge.expiresAt });
    }
    if (req.method === 'POST' && url.pathname === '/api/referrals/attribution/verify') {
      const input = await body(req); const state = await store.read(); const challenge = state.referrals.challenges[String(input.challengeId || '')];
      if (!challenge || challenge.action !== 'attribution' || challenge.status !== 'awaiting-signature' || Date.parse(challenge.expiresAt) < Date.now()) return json(res, 409, { error: 'Referral attribution challenge is invalid or expired.' });
      const publicKey = new PublicKey(walletKey(input.wallet)); if (publicKey.toBase58() !== challenge.wallet) return json(res, 401, { error: 'Wallet does not match the attribution challenge.' });
      if (input.useWalletSession === true) {
        if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error:'Use wallet sign-in from the app origin.' });
        const session = await referralSession(req);
        if (session?.wallet !== challenge.wallet) return json(res, 401, { error:'Sign in with this wallet before continuing.' });
      } else {
        const signature = walletSignature(input.signature); const message = new TextEncoder().encode(referralChallengeStatement(challenge));
        if (!nacl.sign.detached.verify(message, signature, publicKey.toBytes())) return json(res, 401, { error: 'Wallet signature is invalid.' });
      }
      const attribution = await store.update(current => {
        const existing = current.referrals.attributions[challenge.wallet];
        if (existing) return existing;
        const record = { wallet: challenge.wallet, inviterWallet: challenge.inviterWallet, inviterCode: challenge.code, source:challenge.source || 'direct', capturedAt: new Date().toISOString(), lock: 'first-touch', status: 'active' };
        current.referrals.attributions[challenge.wallet] = record; current.referrals.challenges[challenge.id] = { ...challenge, status: 'verified', verifiedAt: record.capturedAt }; return record;
      });
      return json(res, 200, attribution);
    }
    return false;
  };
}
