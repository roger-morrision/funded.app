import { Connection, PublicKey } from '@solana/web3.js';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { pairedClaimExecutionError } from '../paired-token-wallet-claims.mjs';
import { pairedClaimRows } from '../paired-token-claims.mjs';

const ROUTE = /^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/paired-claim\/(creator|referral|x)$/;
const FLAGS = { creator:'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED', referral:'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED', x:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED' };

// Read-only pair-token balances remain available. Execution stays unavailable
// until an owned original journal and exact native receipt recovery are reviewed.
export function createPairedTokenClaimRoutes({ store, referralSession, xSession = async () => null, solanaCluster, solanaRpcUrl,
  respond, env = process.env, connectionFactory = (url, commitment) => new Connection(url, commitment),
  originAllowed = allowedAuthOrigin, listRows = pairedClaimRows }) {
  const json = (res, ...args) => { respond(res, ...args); return true; };
  const enabled = kind => solanaCluster === 'devnet' && env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED === 'true' && env[FLAGS[kind]] === 'true';
  const programId = () => String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
  const xUserOf = async req => { try { return String((await xSession(req))?.user?.id || '') || null; } catch { return null; } };

  return async function handlePairedTokenClaims(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/paired-claims') {
      const session = await referralSession(req);
      if (!session?.wallet || session.wallet !== url.searchParams.get('wallet')) return json(res, 401, { error:'Sign in with this wallet to see pair-token rewards.' });
      if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !programId())
        return json(res, 200, { wallet:session.wallet, claims:[], enabled:false });
      const state = await store.read();
      const claims = await listRows({ connection:connectionFactory(solanaRpcUrl, 'confirmed'), programId:programId(), state,
        wallet:session.wallet, xUserId:await xUserOf(req), env });
      const coins = Object.fromEntries(claims.map(row => [row.mint, { name:String(state.launches?.[row.mint]?.name || '').slice(0, 64),
        symbol:String(state.launches?.[row.mint]?.symbol || '').slice(0, 16) }]));
      return json(res, 200, { wallet:session.wallet, claims, coins, enabled:true,
        kinds:Object.fromEntries(Object.keys(FLAGS).map(kind => [kind, false])),
        executionUnavailable:{code:'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE',error:pairedClaimExecutionError().message} });
    }
    const match = req.method === 'POST' ? url.pathname.match(ROUTE) : null;
    if (!match) return false;
    const [, mint, kind] = match;
    if (!originAllowed(req, env.CORS_ORIGIN)) return json(res, 403, { error:'Claims require the app origin.' });
    if (!enabled(kind) || !programId()) return json(res, 503, { error:'Pair-token claims are not activated.' });
    const session = await referralSession(req);
    if (!session?.wallet || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your wallet to claim.' });
    const wallet = session.wallet, xUserId = kind === 'x' ? await xUserOf(req) : null;
    if (kind === 'x' && !xUserId) return json(res, 401, { error:'Sign in with X to claim this X reward.' });
    const unavailable=pairedClaimExecutionError();
    return json(res,unavailable.status,{code:unavailable.code,error:unavailable.message,retryable:false});
  };
}

export const pairedClaimPath = path => ROUTE.test(path);
