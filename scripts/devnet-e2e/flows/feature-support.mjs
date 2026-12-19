import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { retryTransient } from '../retry.mjs';

export { retryTransient };

// Signs a UTF-8 statement with a throwaway keypair; the API expects base58.
export const signStatement = (keypair, statement) =>
  bs58.encode(nacl.sign.detached(new TextEncoder().encode(statement), keypair.secretKey));

export function expectStatus(response, statuses, label) {
  const wanted = [].concat(statuses);
  if (!wanted.includes(response.status)) {
    throw new Error(`${label}: expected HTTP ${wanted.join('/')}, got ${response.status} ${JSON.stringify(response.data).slice(0, 240)}`);
  }
  return response.data;
}

// Reads one cookie out of Set-Cookie headers as a ready "name=value" Cookie header.
export function cookieFrom(setCookie, name) {
  const row = (setCookie || []).find(line => line.startsWith(`${name}=`));
  return row ? row.split(';')[0] : null;
}

// Six tries back off 1.5 s to 24 s (about 47 s in all), outlasting the app's
// per-minute request limits that refused referral signing on 17 December.
const API_RETRY = ctx => ({ tries:6, ...(ctx.sleep ? { sleep:ctx.sleep } : {}) });

// POST that retries Devnet-side rate limits and gateway errors with backoff.
export const postRetry = (ctx, path, body, options) => retryTransient(async () => {
  const response = await ctx.api.post(path, body, options);
  if ([429, 502, 503, 504].includes(response.status)) throw new Error(`HTTP ${response.status} from ${path}`);
  return response;
}, API_RETRY(ctx));

// Preserve authorization refusals, but retry transient gateway responses before
// decoding their body. Gateways may return HTML while the app is restarting.
export const getRetry = (ctx, path, options) => retryTransient(async () => {
  const response = await ctx.api.get(path, options);
  if ([429, 502, 503, 504].includes(response.status)) throw new Error(`HTTP ${response.status} from ${path}`);
  return response;
}, API_RETRY(ctx));

// Wallet-signed referral session (challenge, sign, verify). Returns the session cookie.
export async function referralSession(ctx, keypair) {
  const wallet = keypair.publicKey.toBase58();
  const prepared = expectStatus(await postRetry(ctx, '/api/referrals/session/prepare', { wallet }), 200, 'session prepare');
  if (!prepared.statement?.includes(wallet)) throw new Error('Session challenge does not name the wallet.');
  const verified = await postRetry(ctx, '/api/referrals/session/verify',
    { challengeId: prepared.challengeId, wallet, signature: signStatement(keypair, prepared.statement) });
  const data = expectStatus(verified, 200, 'session verify');
  const cookie = cookieFrom(verified.setCookie, 'funded_referral_session');
  if (!cookie || data.authenticated !== true || data.wallet !== wallet) throw new Error('Session verify returned no wallet session cookie.');
  if (data.admin === true) throw new Error('A throwaway wallet must not receive an admin session.');
  return { cookie, expiresAt: data.expiresAt };
}

// Challenge/sign/verify pair used by referral registration and attribution.
export async function signedAction(ctx, keypair, action, extra = {}) {
  const wallet = keypair.publicKey.toBase58();
  const prepared = expectStatus(await postRetry(ctx, `/api/referrals/${action}/prepare`, { wallet, ...extra }), 200, `${action} prepare`);
  const verified = await postRetry(ctx, `/api/referrals/${action}/verify`,
    { challengeId: prepared.challengeId, wallet, signature: signStatement(keypair, prepared.statement) });
  return { prepared, data: expectStatus(verified, 200, `${action} verify`) };
}

export const lamportsOf = sol => BigInt(Math.round(sol * 1e9));
