import {requireSolanaCluster} from '../solana-network.js';

export function deploymentCluster(env) {
  const server=String(env.SOLANA_CLUSTER || '').trim();
  const client=String(env.VITE_SOLANA_CLUSTER || '').trim();
  if(server && client && server!==client)throw Error('Server and browser Solana networks must match.');
  return requireSolanaCluster(server || client || 'devnet');
}

// Mainnet program flows (launches, fee router, rewards, claims, agency) stay
// blocked. FUNDED_MAINNET_NON_PROGRAM_WRITES=true opens only flows that need no
// Richpad on-chain program: listing burns, SOL boost payments, watchlists,
// follows, favorites, referral identity and token page metadata reads.
export const MAINNET_NON_PROGRAM_POSTS=Object.freeze(new Set([
  '/api/solana/rpc','/api/listings','/api/listings/quote','/api/burn-receipts',
  '/api/boosts/quote','/api/boosts/prepare','/api/boosts/confirm','/api/boosts/admin','/api/trade/jupiter/build','/api/client-errors','/api/creator-support/issues','/api/listings/admin','/api/mobile-wallet/relay',
  '/api/watchlist','/api/account-preferences','/api/token-metadata','/api/pair-launch/record','/api/tokens/metadata','/api/shares/visit',
  '/api/referrals/registration/prepare','/api/referrals/registration/verify',
  '/api/referrals/attribution/prepare','/api/referrals/attribution/verify',
  '/api/referrals/session/prepare','/api/referrals/session/verify','/api/referrals/session/logout',
  '/api/referrals/session/combined/prepare','/api/referrals/session/combined/verify',
  // Admin auth handshake and the email-OTP confirmation it gates every other
  // admin write behind (see adminWriteNeedsEmail); no per-mint V3 program state.
  '/api/admin/challenge','/api/admin/session','/api/admin/logout','/api/admin/email-confirmation',
  // Non-launch admin config: service-fee pricing, app rate limits, X-post
  // automation and product-issue triage. Each still requires the email
  // confirmation above. Launch/agency/V3-vault admin writes stay excluded:
  // they depend on v3AuthorityKeypair, which Mainnet non-program mode refuses
  // to configure, so allowlisting them would add attack surface with no function.
  '/api/admin/service-fees','/api/admin/app-limits','/api/admin/x-posts/review','/api/admin/x-posts/pause',
  // Contact support: visitor requests and follow-ups (private token per request); no chain state.
  '/api/support/requests','/api/support/requests/lookup',
]));
// Wallet-signed token chat (post, delete own, report) and its session handshake.
export const MAINNET_NON_PROGRAM_POST_PATTERNS=Object.freeze([
  // Phantom-on-phone QR relay: passes requests between this tab and the phone wallet, which signs.
  /^\/api\/mobile-wallet\/(?:callback|relay|sign|sign-request|trade|trade-request|trade-refresh|trade-status|next)\/[a-f0-9]{48}$/,
  /^\/api\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/chat(?:\/(?:delete|report|like))?$/,
  /^\/api\/token-chat\/session\/(?:prepare|verify|revoke)$/,
  // Product-issue review decision; id is a 32-hex token id, not a mint.
  /^\/api\/admin\/product-issues\/[a-f0-9]{32}$/,
  // Support conversation: visitor follow-up and admin reply; ids are 32-hex request ids.
  /^\/api\/support\/requests\/[a-f0-9]{32}\/messages$/,
  /^\/api\/admin\/support-requests\/[a-f0-9]{32}$/,
]);
export const mainnetNonProgramWrites=(env=process.env)=>String(env.FUNDED_MAINNET_NON_PROGRAM_WRITES||'').toLowerCase()==='true';
const MUTATING=new Set(['POST','PUT','PATCH','DELETE']);
export function mainnetMutationBlocked(cluster,method,pathname,env=process.env) {
  requireSolanaCluster(cluster);
  if(cluster!=='mainnet-beta' || ['GET','HEAD','OPTIONS'].includes(method))return false;
  if(method==='POST' && pathname==='/api/solana/rpc')return false;
  return !(mainnetNonProgramWrites(env) && MUTATING.has(method)
    && (MAINNET_NON_PROGRAM_POSTS.has(pathname) || MAINNET_NON_PROGRAM_POST_PATTERNS.some(pattern => pattern.test(pathname))));
}

export function rpcWriteBlocked(cluster,method,env=process.env) {
  requireSolanaCluster(cluster);
  if(cluster!=='mainnet-beta')return false;
  if(method==='requestAirdrop')return true;
  return method==='sendTransaction' && !mainnetNonProgramWrites(env);
}
const subscriptionMethods=new Set(['accountSubscribe','accountUnsubscribe','logsSubscribe','logsUnsubscribe',
  'programSubscribe','programUnsubscribe','signatureSubscribe','signatureUnsubscribe','slotSubscribe',
  'slotUnsubscribe','rootSubscribe','rootUnsubscribe','slotsUpdatesSubscribe','slotsUpdatesUnsubscribe','ping']);
export function readOnlyRpcSubscription(request) {
  return Boolean(request && !Array.isArray(request) && request.jsonrpc==='2.0'
    && subscriptionMethods.has(request.method) && (request.params===undefined || Array.isArray(request.params)));
}
