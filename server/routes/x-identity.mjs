import { authCookie, OAUTH_SECONDS, cookieValue, SESSION_SECONDS, allowedAuthOrigin } from '../x-auth.mjs';
import { xLookupHttpError } from '../x-user-lookup.mjs';
import {v3SourceAllocation} from '../v3-residual-source.mjs';
import { createReadCache } from '../read-cache.mjs';
import {expectedCreatorRewardAmount} from '../v3-reward-funding-records.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';
import {awaitingAutomaticXFunding} from '../custody-funding-kinds.mjs';

// Called after the shared request policy, rate limit, and authorization checks.
// Return true only after sending a response; false lets the router continue.
export function createXIdentityRoutes({
  xConfig,
  store,
  clientKey,
  xOAuthConfigured,
  xCallbackUrl,
  xAuth,
  html: respondHtml,
  xSession,
  resolveXUser,
  solanaCluster,
  v3LaunchConfig,
  env = process.env,
  respond,
}) {
  const json = (...args) => { respond(...args); return true; };
  const html = (...args) => { respondHtml(...args); return true; };
  // The public status page polls V3 readiness on every load; the full on-chain proof
  // takes about a second. Share one result for 15 seconds (then serve it up to 2 more
  // minutes while one refresh runs) here only. Launch and claim
  // writes still call v3LaunchConfig() directly, so enforcement is unchanged.
  const publicReadinessCache = createReadCache({ ttlMs:15000, staleMs:120000, maxEntries:1 });
  return async function handleXIdentityRoutes(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/x/oauth/start') {
      const config = xConfig();
      if (!config.clientId || !config.clientSecret) return json(res, 503, { error: 'X OAuth is not configured on the server.' });
      if (!await store.chargeRpcRate(`x-start:${clientKey(req)}`, 1, 10, Math.floor(Date.now()/60000)*60000)) return json(res, 429, { error: 'Please wait before signing in again.' });
      if (!xOAuthConfigured(req)) return json(res, 503, { error: 'Configure an exact X OAuth callback URL for this app origin.' });
      const callbackUrl = xCallbackUrl(req);
      const { state, binding, challenge } = await xAuth.start(callbackUrl);
      const params = new URLSearchParams({ response_type: 'code', client_id: config.clientId, redirect_uri: callbackUrl, scope: 'tweet.read users.read', state, code_challenge: challenge, code_challenge_method: 'S256' });
      res.writeHead(302, { location: `https://x.com/i/oauth2/authorize?${params.toString()}`, 'cache-control': 'no-store', 'set-cookie': authCookie('funded_x_oauth', binding, OAUTH_SECONDS, callbackUrl) });
      res.end(); return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/x/oauth/callback') {
      const state = String(url.searchParams.get('state') || '');
      const code = String(url.searchParams.get('code') || '');
      const request = await xAuth.consume(state, cookieValue(req, 'funded_x_oauth'));
      res.setHeader('cache-control', 'no-store');
      res.setHeader('referrer-policy', 'no-referrer');
      if (!request) return html(res, 400, 'X sign-in expired', 'Start sign-in again in this browser. The request expired or was already used.');
      res.setHeader('set-cookie', authCookie('funded_x_oauth', '', 0, request.callbackUrl));
      if (url.searchParams.get('error')) return html(res, 400, 'X sign-in cancelled', 'X sign-in was cancelled. Start again when ready.');
      if (!code) return html(res, 400, 'X sign-in failed', 'No authorization code was received. Start again.');
      const config = xConfig();
      const form = new URLSearchParams({ code, grant_type: 'authorization_code', redirect_uri: request.callbackUrl, code_verifier: request.verifier });
      let tokenResponse;
      try { tokenResponse = await fetch('https://api.x.com/2/oauth2/token', { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(10000) }); }
      catch { return html(res, 503, 'X sign-in unavailable', 'X could not be reached. Start sign-in again shortly.'); }
      const token = await tokenResponse.json().catch(() => ({}));
      if (tokenResponse.status === 402) return html(res, 503, 'X sign-in unavailable', 'X API credits are unavailable. Contact the richpad.fun operator.');
      if (!tokenResponse.ok || !token.access_token) return html(res, 502, 'X sign-in failed', 'X did not issue an access token. Check the exact callback URL and OAuth settings.');
      let userResponse;
      try { userResponse = await fetch('https://api.x.com/2/users/me?user.fields=id,name,username', { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(10000) }); }
      catch { return html(res, 503, 'X profile unavailable', 'X could not load the account profile. Start sign-in again shortly.'); }
      const profile = await userResponse.json().catch(() => ({}));
      if (userResponse.status === 402) return html(res, 503, 'X profile unavailable', 'X API credits are unavailable. Contact the richpad.fun operator.');
      if (!userResponse.ok || !profile.data?.id) return html(res, 502, 'X profile lookup failed', 'X sign-in succeeded but the account profile could not be loaded.');
      await xAuth.revoke(cookieValue(req, 'funded_x_session'));
      const sessionId = await xAuth.issue(profile.data);
      res.writeHead(302, { location: '/?x=connected#rewards', 'set-cookie': [authCookie('funded_x_session', sessionId, SESSION_SECONDS, request.callbackUrl), authCookie('funded_x_oauth', '', 0, request.callbackUrl)] });
      res.end(); return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/x/me') {
      const session = await xSession(req);
      res.setHeader('cache-control', 'no-store');
      return json(res, 200, { configured: xOAuthConfigured(req), authenticated: Boolean(session), user: session?.user || null });
    }
    if (req.method === 'GET' && url.pathname === '/api/x/resolve') {
      // A prior provider failure must not block a fresh lookup after X recovers.
      if (!await store.chargeRpcRate(`x-resolve:${clientKey(req)}`, 1, 10, Math.floor(Date.now() / 60_000) * 60_000)) return json(res, 429, { error: 'X account lookup limit reached; retry shortly.' });
      let resolved;
      try { resolved = await resolveXUser(url.searchParams.get('handle')); }
      catch (error) {
        const failure = xLookupHttpError(error);
        if (failure) return json(res, failure.status, { error: failure.message });
        throw error;
      }
      if ((await store.read()).creatorProfiles?.[resolved.id]?.optedOut) return json(res, 409, { error: 'This creator has opted out of new support launches.' });
      return json(res, 200, resolved);
    }
    if (req.method === 'GET' && url.pathname === '/api/mint-router/status') {
      return json(res, 410, { error:'This legacy route is retired. Use /api/v3-launch-config.' });
    }
    if (req.method === 'GET' && url.pathname === '/api/mint-router/creator-settlement-status')
      return json(res, 410, { error:'This legacy route is retired. Use V3 collection status.' });
    if (req.method === 'GET' && url.pathname === '/api/x-fee/status') {
      const reasons = [];
      const oauth = xConfig?.();
      if (solanaCluster !== 'devnet') reasons.push('V3 X claims require Devnet.');
      if (env.FUNDED_V3_X_CLAIMS_ENABLED !== 'true') reasons.push('V3 X claims are disabled.');
      if (!oauth?.clientId || !oauth?.clientSecret || !xOAuthConfigured?.(req))
        reasons.push('X OAuth is unavailable for this app origin.');
      if (!String(env.X_BEARER_TOKEN || '').trim() || resolveXUser?.health?.())
        reasons.push('X account lookup is unavailable.');
      if (!v3LaunchConfig) reasons.push('V3 launch readiness is unavailable.');
      else {
        try {
          const launch = await publicReadinessCache('v3-launch',
            ()=>trackProcessOperation('x-public-launch-readiness',v3LaunchConfig));
          if (!launch.ready) reasons.push(...(launch.reasons || ['V3 launch readiness is unavailable.']));
        } catch { reasons.push('V3 launch readiness is unavailable.'); }
      }
      return json(res, 200, { ready:reasons.length === 0, reasons,
        checkedAt:new Date().toISOString(), scope:'per-mint-v3', cluster:solanaCluster });
    }
    if (req.method === 'GET' && url.pathname === '/api/x-fee/claims') {
      const session = await xSession(req);
      res.setHeader('cache-control', 'no-store');
      if (!session?.user?.username) return json(res, 401, { error: 'Sign in with X to view claims.' });
      const handle = `@${session.user.username}`.toLowerCase();
      const v3 = [];
      if (solanaCluster === 'devnet' && process.env.FUNDED_V3_X_CLAIMS_ENABLED === 'true') {
        const ledger = await store.read();
        for (const [signature, funding] of Object.entries(ledger.v3CreatorRewardFunding || {})) {
          let source;try{source=v3SourceAllocation(ledger,signature);}catch{continue;}
          if(source.residualPlanHash&&funding.residualPlanHash!==source.residualPlanHash)continue;
          const settled = ledger.v3Settlements?.[source.collectionSignature];
          const launch = ledger.launches?.[funding.mint];
          const collection = ledger.collections?.[source.collectionSignature];
          const amount = source.allocation?.creatorDirected?.xLamports;
          const holder = source.allocation?.creatorDirected?.holderLamports;
          const claim = ledger.v3XClaims?.[signature];
          // An interrupted X wallet pre-funding stays listed: the execute route resumes it
          // (v3-x-claims), and hiding it would leave the reward with no way to finish.
          const resumable = funding.xWalletPreFunding && ['awaiting-wallet-signature','verification-pending'].includes(funding.status);
          if ((funding.status !== 'finalized' && !resumable) || settled?.status !== 'finalized'
            || !launch?.onchainVerified || launch.cluster !== 'devnet'
            || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
            || String(launch.xUserId) !== String(session.user.id)
            || collection?.mint !== funding.mint || !collection.onchainVerified
            || collection.status !== 'collected' || settled.mint !== funding.mint
            || !/^[1-9]\d*$/.test(String(amount || ''))
            || !/^\d+$/.test(String(holder || ''))
            || funding.amount !== String(expectedCreatorRewardAmount(funding, source.allocation.creatorDirected))
            || (claim && (claim.xUserId !== String(session.user.id)
              || claim.mint !== funding.mint || claim.amountLamports !== amount))) continue;
          const lamports = BigInt(amount);
          const payment = claim?.payment;
          const paid = claim?.status === 'paid' && payment?.finalized === true
            && payment?.balanceDeltaVerified === true;
          v3.push({ id:signature, scope:'per-mint-v3', mint:funding.mint,
            status:paid ? 'paid' : claim?.status || 'ready',
            amountLamports:String(lamports),
            amountSol:lamports <= BigInt(Number.MAX_SAFE_INTEGER)
              ? Number(lamports) / 1_000_000_000 : null,
            receiptVerified:paid, canPrepare:!paid,
            payoutWallet:paid ? claim.wallet : null,
            payoutSignature:paid ? payment.signature : null, paidAt:paid ? claim.paidAt : null });
        }
        // Settled fees whose reward vault funding is deferred until this claim.
        const ledger2 = ledger;
        for (const [signature, settled] of Object.entries(ledger2.v3Settlements || {})) {
          const launch = ledger2.launches?.[settled.mint];
          const collection = ledger2.collections?.[signature];
          const amount = settled.allocationPlan?.creatorDirected?.xLamports;
          if (ledger2.v3CreatorRewardFunding?.[signature] || settled.status !== 'finalized'
            || settled.allocationPlan?.status !== 'allocated-not-funded'
            || !launch?.onchainVerified || launch.cluster !== 'devnet'
            || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
            || String(launch.xUserId) !== String(session.user.id)
            || collection?.mint !== settled.mint || !collection.onchainVerified
            || collection.status !== 'collected'
            || !/^[1-9]\d*$/.test(String(amount || ''))) continue;
          const lamports = BigInt(amount), funding = awaitingAutomaticXFunding(process.env, settled);
          v3.push({ id:signature, scope:'per-mint-v3', mint:settled.mint, status:funding ? 'funding' : 'ready',
            amountLamports:String(lamports),
            amountSol:lamports <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(lamports) / 1_000_000_000 : null,
            receiptVerified:false, canPrepare:!funding, payoutWallet:null, payoutSignature:null, paidAt:null });
        }
      }
      return json(res, 200, { handle, claims:v3 });
    }
    if (req.method === 'POST' && url.pathname === '/api/x/logout') {
      if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(res, 403, { error: 'Sign out from the app origin.' });
      await xAuth.revoke(cookieValue(req, 'funded_x_session'));
      res.writeHead(204, { 'cache-control': 'no-store', 'set-cookie': authCookie('funded_x_session', '', 0, xCallbackUrl(req)) });
      res.end(); return true;
    }
    return false;
  };
}
