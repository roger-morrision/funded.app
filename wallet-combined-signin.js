import { Buffer } from 'buffer';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { canSignTransactions, connectWalletProvider, walletAddress } from './wallet-core.js';
import { walletSignInReferralContext } from './src/features/referrals/signin-context.js';

const fail = message => { throw new Error(message); };
const chainId = cluster => `solana:${cluster === 'mainnet-beta' ? 'mainnet' : cluster}`;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayName = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get;
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length').get;
function uint8ArrayBytes(value, minLength, maxLength = minLength) {
  // Wallet bytes can originate in another realm; inspect their internal type
  // and length before copying, without trusting realm-local instanceof,
  // Symbol.toStringTag, or a forged own length property.
  if (typedArrayName.call(value) !== 'Uint8Array') return null;
  const length = typedArrayLength.call(value);
  return length >= minLength && length <= maxLength ? new Uint8Array(value) : null;
}
function address(value) {
  if (typeof value !== 'string' || bs58.decode(value).length !== 32 || bs58.encode(bs58.decode(value)) !== value) fail('Invalid wallet account.');
  return value;
}
function validateChallenge(challenge, kind, origin, cluster) {
  const site = new URL(origin);
  if (site.origin !== origin || !['https:', 'http:'].includes(site.protocol) || !['devnet','testnet','mainnet-beta'].includes(cluster)) fail('Invalid sign-in origin or cluster.');
  if (!['siws','phantom-connect'].includes(kind) || challenge?.kind !== kind || challenge.origin !== origin || challenge.cluster !== cluster
    || !/^[A-Za-z0-9_-]{43}$/.test(challenge.challengeId || '') || !Number.isSafeInteger(challenge.expiresAt)
    || challenge.expiresAt <= Date.now() || challenge.expiresAt > Date.now() + 305000) fail('Invalid or expired combined sign-in challenge.');
  if (kind === 'siws') {
    const input = challenge.input;
    if (!input || input.domain !== site.host || input.uri !== `${origin}/` || input.version !== '1' || input.chainId !== chainId(cluster)
      || typeof input.statement !== 'string' || !input.statement || input.statement.length > 2048
      || !/^[a-zA-Z0-9]{8,128}$/.test(input.nonce || '') || !Number.isFinite(Date.parse(input.issuedAt))
      || Date.parse(input.issuedAt) > Date.now() + 5000 || Date.parse(input.issuedAt) >= challenge.expiresAt
      || Date.parse(input.expirationTime) !== challenge.expiresAt) fail('Invalid SIWS challenge binding.');
  } else {
    const url = new URL(challenge.appUrl);
    const nonce = url.searchParams.get('walletAuthNonce') || '';
    const legacy = url.searchParams.size === 1 && /^[a-zA-Z0-9]{8,128}$/.test(nonce);
    const referralBound = url.searchParams.size === 2 && /^[0-9a-f]{48}$/.test(nonce)
      && /^[0-9a-f]{64}$/.test(url.searchParams.get('walletReferralBinding') || '');
    if (url.origin !== origin || url.username || url.password || url.hash || url.pathname !== '/'
      || (!legacy && !referralBound)) fail('Invalid Phantom challenge URL.');
  }
  return challenge;
}
function verified(data, wallet) {
  if (!data?.authenticated || data.wallet !== wallet || !Number.isFinite(Number(data.expiresAt)) || Number(data.expiresAt) <= Date.now() + 5000) fail('Wallet sign-in could not be completed.');
  return data;
}

export async function prepareCombinedWalletSignIn(request, kind, origin, cluster, referralContext) {
  let response;
  const context = walletSignInReferralContext({ attribution:{ code:referralContext?.referralCode, source:referralContext?.referralSource } });
  try { response = await request('/api/referrals/session/combined/prepare', { method:'POST', body:{ kind, ...context } }); }
  catch { return null; }
  if (!response?.available) return null;
  return validateChallenge(response.data, kind, origin, cluster);
}

export async function connectWalletWithCombinedSignIn({ provider, request, complete, assertCurrent = () => {}, origin, cluster, referralContext, interactive = true, connect = connectWalletProvider }) {
  assertCurrent();
  if (canSignTransactions(provider)) {
    let response;
    try { response = await request('/api/referrals/session'); } catch {}
    assertCurrent();
    if (response?.available && response.data?.authenticated && response.data.wallet === walletAddress(provider) && Number(response.data.expiresAt) > Date.now() + 5000) return { provider, publicKey:provider.publicKey, authenticated:true,...(response.data.walletReferral?{walletReferral:response.data.walletReferral}:{}) };
  }
  let challenge = null;
  if (interactive && typeof provider?.signIn === 'function') {
    challenge = await prepareCombinedWalletSignIn(request, 'siws', origin, cluster, referralContext);
    assertCurrent();
  }
  if (!challenge) {
    assertCurrent();
    const connected = await connect(provider);
    assertCurrent();
    return { ...connected, authenticated:false };
  }
  assertCurrent();
  let output = await provider.signIn(challenge.input);
  assertCurrent();
  if (Array.isArray(output)) { if (output.length !== 1) fail('Invalid SIWS output.'); output = output[0]; }
  // Raw Phantom returns address (a PublicKey or string); Wallet Standard
  // returns account.address. Validate the returned identity, never substitute
  // the provider's current key for a missing or malformed response identity.
  const rawWallet = output?.address === undefined ? undefined
    : address(typeof output.address === 'string' ? output.address : output.address?.toBase58?.());
  const wallet = address(output?.account === undefined ? rawWallet : output.account?.address);
  if (rawWallet !== undefined && rawWallet !== wallet) fail('Wallet account changed during sign-in.');
  const publicKey = output.account?.publicKey === undefined ? undefined : uint8ArrayBytes(output.account.publicKey, 32);
  if (wallet !== walletAddress(provider) || !canSignTransactions(provider)
    || (publicKey !== undefined && (!publicKey || bs58.encode(publicKey) !== wallet))) fail('Wallet account changed during sign-in.');
  const signature = uint8ArrayBytes(output.signature, 64), signedMessage = uint8ArrayBytes(output.signedMessage, 1, 6144);
  if (!signature || !signedMessage
    || (output.signatureType !== undefined && output.signatureType !== 'ed25519')) fail('Invalid SIWS signature output.');
  const body = { challengeId:challenge.challengeId, kind:'siws', wallet, signedMessage:Buffer.from(signedMessage).toString('base64'), signature:bs58.encode(signature),
    ...(output.signatureType === undefined ? {} : { signatureType:output.signatureType }) };
  // Keep account checks inside the cookie-changing queue so a late switch
  // triggers its cleanup before the verification task can settle.
  const guard = () => {
    assertCurrent();
    if (walletAddress(provider) !== wallet || !canSignTransactions(provider)) fail('Wallet account changed during sign-in.');
  };
  guard();
  const result = await complete(body, { assertCurrent:guard });
  guard();
  verified(result, wallet);
  return { provider, publicKey:provider.publicKey, authenticated:true,...(result.walletReferral?{walletReferral:result.walletReferral}:{}) };
}

export async function redeemPhantomConnectSignIn({ session, challenge, complete, assertCurrent = () => {}, origin, cluster }) {
  assertCurrent();
  validateChallenge(challenge, 'phantom-connect', origin, cluster);
  const wallet = address(session?.publicKey || session?.public_key);
  if (typeof session.session !== 'string' || session.session.length > 8192) fail('Invalid Phantom signed session.');
  const opened = nacl.sign.open(bs58.decode(session.session), bs58.decode(wallet));
  if (!opened) fail('Invalid Phantom session signature.');
  const proof = JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(opened));
  const app = new URL(proof.app_url);
  if (app.origin !== origin || app.username || app.password || proof.chain !== 'solana' || proof.cluster !== cluster) fail('Invalid Phantom session origin or network.');
  if (proof.app_url !== challenge.appUrl) return null;
  if (!Number.isSafeInteger(proof.timestamp) || proof.timestamp * 1000 > Date.now() + 5000 || proof.timestamp * 1000 >= challenge.expiresAt
    // The signed app_url already carries this challenge's nonce; the lower bound only tolerates a slow phone clock.
    || proof.timestamp < Math.floor((challenge.expiresAt - 300000 - 120000) / 1000))
    // Diagnostic offsets only (seconds): session time versus challenge issue time and versus this desktop's clock.
    fail(`Invalid Phantom session timestamp. [vs challenge ${Math.round((proof.timestamp * 1000 - (challenge.expiresAt - 300000)) / 1000)}s; vs desktop ${Math.round((proof.timestamp * 1000 - Date.now()) / 1000)}s]`);
  assertCurrent();
  const result = await complete({ challengeId:challenge.challengeId, kind:'phantom-connect', wallet, session:session.session }, { assertCurrent });
  assertCurrent();
  return verified(result, wallet);
}
