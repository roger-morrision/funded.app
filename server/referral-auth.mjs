import { createHash, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { PublicKey } from '@solana/web3.js';
import { createCombinedWalletAuth } from './combined-wallet-auth.mjs';
import assert from 'node:assert/strict';
import {originalProcessStore} from './process-store-ownership.mjs';
import {requireWalletReferralClient} from './wallet-referral-client.mjs';

const CHALLENGE_SECONDS = 10 * 60;
export const REFERRAL_SESSION_SECONDS = 7 * 24 * 60 * 60; // 7 days: a remembered wallet is not asked to sign again every hour
const digest = value => createHash('sha256').update(value).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const owners=new WeakMap();

export function requireOwnedReferralAuth(auth,pins){
  const owned=owners.get(auth);assert(owned,'Actual owned referral authentication required.');
  assert(pins&&Object.getPrototypeOf(pins)===Object.prototype,'Exact referral auth owner pins required.');
  const fields=Object.getOwnPropertyDescriptors(pins),keys=['store','walletReferralClient'];
  assert(Reflect.ownKeys(fields).length===keys.length&&keys.every(key=>fields[key]?.enumerable&&'value' in fields[key]),'Exact referral auth owner data required.');
  assert.equal(originalProcessStore(fields.store.value),originalProcessStore(owned.store),'Referral auth store owner differs.');
  assert.equal(fields.walletReferralClient.value,owned.walletReferralClient,'Referral auth private identity client owner differs.');
  if(owned.walletReferralClient)requireWalletReferralClient(owned.walletReferralClient,{store:owned.store});
  return auth;
}

function canonicalWallet(value) {
  return new PublicKey(String(value || '').trim()).toBase58();
}

function verifyWalletMessage(statement, signature, wallet) {
  try {
    return nacl.sign.detached.verify(
      new TextEncoder().encode(statement),
      bs58.decode(String(signature || '')),
      new PublicKey(wallet).toBytes(),
    );
  } catch {
    return false;
  }
}

export function createReferralAuth(store, { verifyMessage = verifyWalletMessage, walletReferralClient = null, requireWalletReferralIdentity = false } = {}) {
  const issueSession = async (canonical, walletIdentityEpoch = null) => {
    const token = opaque();
    const createdAt = Date.now();
    const expiresAt = createdAt + REFERRAL_SESSION_SECONDS * 1000;
    await store.authPut('referral-session', digest(token), { wallet: canonical, createdAt, expiresAt,
      ...(walletIdentityEpoch ? {walletIdentityEpoch} : {}) }, expiresAt);
    return { token, wallet: canonical, expiresAt };
  };
  const combined = createCombinedWalletAuth(store, issueSession, {walletReferralClient,requireWalletReferralIdentity});
  const auth=Object.freeze({
    ...combined,
    async start(wallet) {
      const canonical = canonicalWallet(wallet);
      const challengeId = opaque();
      const nonce = randomBytes(24).toString('hex');
      const statement = `Sign in to richpad.fun\nWallet: ${canonical}\nUse referrals and token discussions with one session.\nNo transaction or network fee.\nNonce: ${nonce}`;
      await store.authPut('referral-challenge', digest(challengeId), { wallet: canonical, statement }, Date.now() + CHALLENGE_SECONDS * 1000);
      return { challengeId, wallet: canonical, statement, expiresInSeconds: CHALLENGE_SECONDS };
    },
    async verify(challengeId, wallet, signature) {
      if (!validToken(challengeId)) return null;
      const challenge = await store.authTake('referral-challenge', digest(challengeId));
      if (!challenge) return null;
      let canonical;
      try { canonical = canonicalWallet(wallet); } catch { return null; }
      if (canonical !== challenge.wallet || !verifyMessage(challenge.statement, signature, canonical)) return null;
      return issueSession(canonical);
    },
    session(token) {
      if (!validToken(token)) return null;
      const current = store.authRead('referral-session', digest(token));
      if (!combined.requiresWalletReferralIdentity()) return current;
      return Promise.resolve(current).then(async session => await combined.walletIdentitySessionCurrent(session) ? session : null);
    },
    revoke(token) {
      return validToken(token) ? store.authDelete('referral-session', digest(token)) : undefined;
    },
  });
  owners.set(auth,{store,walletReferralClient});
  return auth;
}
