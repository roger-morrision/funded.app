import { createHash, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { PublicKey } from '@solana/web3.js';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireWalletReferralClient} from './wallet-referral-client.mjs';
import {identityData,walletIdentityProof} from './wallet-referral-http-data.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const kindValid = kind => kind === 'siws' || kind === 'phantom-connect';
const keyKind = 'referral-combined-challenge';

function siwsMessage(input, wallet) {
  return `${input.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${input.statement}\n\nURI: ${input.uri}\nVersion: ${input.version}\nChain ID: ${input.chainId}\nNonce: ${input.nonce}\nIssued At: ${input.issuedAt}\nExpiration Time: ${input.expirationTime}`;
}

function validProof(challenge, input, now) {
  try {
    const publicKey = new PublicKey(input.wallet);
    if (publicKey.toBase58() !== input.wallet) return false;
    if (challenge.kind === 'siws') {
      if (input.signatureType !== undefined && input.signatureType !== 'ed25519') return false;
      if (typeof input.signedMessage !== 'string' || input.signedMessage.length > 8192) return false;
      const bytes = Buffer.from(input.signedMessage, 'base64');
      if (bytes.toString('base64') !== input.signedMessage || !bytes.equals(Buffer.from(siwsMessage(challenge.input, input.wallet)))) return false;
      return typeof input.signature === 'string' && input.signature.length < 128 && nacl.sign.detached.verify(bytes, bs58.decode(input.signature), publicKey.toBytes());
    }
    if (typeof input.session !== 'string' || input.session.length > 8192) return false;
    const opened = nacl.sign.open(bs58.decode(input.session), publicKey.toBytes());
    if (!opened) return false;
    const session = JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(opened));
    return session.app_url === challenge.appUrl && session.chain === 'solana'
      && session.cluster === challenge.cluster && Number.isSafeInteger(session.timestamp)
      && session.timestamp >= Math.floor(challenge.createdAt / 1000)
      && session.timestamp * 1000 <= now + 5000 && session.timestamp * 1000 < challenge.expiresAt;
  } catch { return false; }
}

export function createCombinedWalletAuth(store, issueSession, options = {}) {
  const settings = identityData(options, ['walletReferralClient','requireWalletReferralIdentity'], []);
  assert(settings.requireWalletReferralIdentity === undefined || typeof settings.requireWalletReferralIdentity === 'boolean');
  const identityRequired = settings.requireWalletReferralIdentity === true || settings.walletReferralClient != null;
  const identityClient = settings.walletReferralClient == null ? null : requireWalletReferralClient(settings.walletReferralClient, {store});
  const privateIdentity = cluster => {
    assert(cluster === 'devnet', 'Private wallet identity is Devnet-only.');
    assert(identityClient, 'Actual private wallet identity client is unavailable.');
    return requireWalletReferralClient(identityClient, {store});
  };
  return {
    requiresWalletReferralIdentity: () => identityRequired,
    async walletReferralSessionState(session) {
      if (!identityRequired || !session) return undefined;
      return privateIdentity('devnet').referralState(session.wallet);
    },
    async walletIdentitySessionCurrent(session) {
      if (!identityRequired) return true;
      if (!identityClient || !session) return false;
      try {
        await identityClient.assertCurrent();
        const marker = identityData(session.walletIdentityEpoch, ['version','generationId','generationIdentityDigest']);
        return same(marker, identityClient.sessionContext());
      } catch { return false; }
    },
    async prepareCombined(kind, origin, cluster, selection = {referralCode:null,referralSource:null}) {
      if (identityRequired) return privateIdentity(cluster).prepare({kind,origin,...identityData(selection,['referralCode','referralSource'])});
      if (!kindValid(kind)) throw new Error('Unsupported combined sign-in kind.');
      const url = new URL(origin);
      if (url.origin !== origin || !['https:', 'http:'].includes(url.protocol) || !['devnet','testnet','mainnet-beta'].includes(cluster)) throw new Error('Invalid combined sign-in configuration.');
      const challengeId = randomBytes(32).toString('base64url');
      const nonce = randomBytes(24).toString('hex');
      const createdAt = Date.now(), expiresAt = createdAt + 300000;
      const challenge = { kind, origin, cluster, createdAt, expiresAt,
        ...(kind === 'siws' ? {input:{domain:url.host, uri:`${origin}/`, version:'1',
          statement:`Sign in to ${url.host}. No transaction or network fee.`, nonce,
          chainId:`solana:${cluster === 'mainnet-beta' ? 'mainnet' : cluster}`, issuedAt:new Date(createdAt).toISOString(), expirationTime:new Date(expiresAt).toISOString()}}
          : { appUrl:`${origin}/?walletAuthNonce=${nonce}` }) };
      await store.authPut(keyKind, digest(challengeId), challenge, expiresAt);
      const { createdAt:unused, ...response } = challenge;
      return { challengeId, ...response };
    },
    async verifyCombined(input, origin, cluster) {
      if (identityRequired) {
        const client = privateIdentity(cluster);
        let proof;
        try { proof = walletIdentityProof(input); } catch { return null; }
        const result = await client.redeem({origin,input:proof});
        if (!result) return null;
        await client.assertCurrent();
        // This epoch is only a session-reuse hint. It never replaces the
        // resident's immutable proof/first-touch transaction or source checks.
        const session = await issueSession(result.wallet, client.sessionContext());
        try { await client.assertCurrent(); }
        catch (error) { await store.authDelete('referral-session', digest(session.token)).catch(() => {}); throw error; }
        return {...session,walletReferral:result.walletReferral};
      }
      if (!input || !validId(input.challengeId) || !kindValid(input.kind)) return null;
      const key = digest(input.challengeId);
      const challenge = await store.authRead(keyKind, key);
      const now = Date.now();
      if (!challenge || challenge.kind !== input.kind || challenge.origin !== origin || challenge.cluster !== cluster
        || !(challenge.createdAt <= now && challenge.expiresAt > now) || !validProof(challenge, input, now)) return null;
      // Proof validation cannot let an attacker burn another wallet's challenge.
      // Atomic take after verification makes simultaneous redemptions one-use.
      const consumed = await store.authTake(keyKind, key);
      if (!consumed || consumed.expiresAt <= Date.now()) return null;
      return issueSession(input.wallet);
    },
  };
}
