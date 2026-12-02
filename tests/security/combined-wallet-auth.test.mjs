import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { createFileAuthStore } from '../../server/file-auth-store.mjs';
import { createReferralAuth } from '../../server/referral-auth.mjs';
import { createReferralIdentityRoutes } from '../../server/routes/referral-identity.mjs';
import { createAdminJwt } from '../../server/admin-jwt.mjs';

const origin = 'https://funded.vip';
const pair = nacl.sign.keyPair();
const wallet = bs58.encode(pair.publicKey);
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'combined-auth-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  return createReferralAuth(createFileAuthStore(join(dir, 'auth.json')));
}
function siws(challenge, edits = {}) {
  const i = { ...challenge.input, ...edits };
  const message = `${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
  const bytes = Buffer.from(message);
  return { challengeId:challenge.challengeId, kind:'siws', wallet, signedMessage:bytes.toString('base64'), signature:bs58.encode(nacl.sign.detached(bytes, pair.secretKey)), signatureType:'ed25519' };
}
function phantom(challenge, edits = {}, signer = pair) {
  const bytes = Buffer.from(JSON.stringify({ app_url:challenge.appUrl, timestamp:Math.floor(Date.now()/1000), chain:'solana', cluster:'devnet', ...edits }));
  return { challengeId:challenge.challengeId, kind:'phantom-connect', wallet, session:bs58.encode(nacl.sign(bytes, signer.secretKey)) };
}

test('SIWS exact server message grants an opaque existing one-hour referral session', async t => {
  const auth = await setup(t);
  assert.equal(typeof auth.prepareCombined, 'function');
  const challenge = await auth.prepareCombined('siws', origin, 'devnet');
  assert.equal(challenge.origin, origin);
  assert.equal(challenge.input.domain, 'funded.vip');
  assert.equal(challenge.input.uri, 'https://funded.vip/');
  assert.equal(challenge.input.statement, 'Sign in to funded.vip. No transaction or network fee.');
  assert.equal(challenge.input.chainId, 'solana:devnet');
  assert.equal(Date.parse(challenge.input.expirationTime) - Date.parse(challenge.input.issuedAt), 300000);
  const result = await auth.verifyCombined(siws(challenge), origin, 'devnet');
  assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await auth.session(result.token)).wallet, wallet);
  assert.ok(Math.abs(result.expiresAt-Date.now()-3600000)<1000);
  assert.equal(await auth.verifyCombined(siws(challenge), origin, 'devnet'), null);
});
test('SIWS names the validated Mainnet origin in the signed statement', async t => {
  const auth = await setup(t);
  const mainnetOrigin = 'https://richpad.fun';
  const challenge = await auth.prepareCombined('siws', mainnetOrigin, 'mainnet-beta');
  assert.equal(challenge.input.domain, 'richpad.fun');
  assert.equal(challenge.input.statement, 'Sign in to richpad.fun. No transaction or network fee.');
  const wrongStatement = siws(challenge, { statement:'Sign in to funded.vip. No transaction or network fee.' });
  assert.equal(await auth.verifyCombined(wrongStatement, mainnetOrigin, 'mainnet-beta'), null);
  assert.ok(await auth.verifyCombined(siws(challenge), mainnetOrigin, 'mainnet-beta'));
});
test('SIWS rejects signed changes, wrong signatures and mismatched binding without burning challenge', async t => {
  const auth = await setup(t);
  assert.equal(typeof auth.prepareCombined, 'function');
  for (const edit of [{nonce:'wrong'}, {domain:'evil.test'}, {uri:'https://evil.test/'}, {version:'2'}, {chainId:'solana:mainnet'}, {issuedAt:'2020-01-01T00:00:00.000Z'}, {expirationTime:'2099-01-01T00:00:00.000Z'}]) {
    const c = await auth.prepareCombined('siws', origin, 'devnet');
    assert.equal(await auth.verifyCombined(siws(c,edit), origin,'devnet'),null);
    assert.ok(await auth.verifyCombined(siws(c), origin,'devnet'));
  }
  const c = await auth.prepareCombined('siws',origin,'devnet'); const proof=siws(c);
  for (const bad of [{...proof,signature:bs58.encode(new Uint8Array(64))}, {...proof,wallet:bs58.encode(nacl.sign.keyPair().publicKey)}, {...proof,kind:'phantom-connect'}, {...proof,signatureType:'unknown'}, {...proof,signedMessage:'%%%'}]) assert.equal(await auth.verifyCombined(bad,origin,'devnet'),null);
  assert.equal(await auth.verifyCombined(proof,'https://evil.test','devnet'),null);
  assert.equal(await auth.verifyCombined(proof,origin,'mainnet-beta'),null);
  assert.ok(await auth.verifyCombined(proof,origin,'devnet'));
});
test('Phantom accepts nonce-bound signed connect proof once with one concurrent winner', async t => {
  const auth=await setup(t); assert.equal(typeof auth.prepareCombined,'function');
  const c=await auth.prepareCombined('phantom-connect',origin,'devnet');
  assert.equal(new URL(c.appUrl).origin,origin); assert.ok(new URL(c.appUrl).searchParams.get('walletAuthNonce'));
  const results=await Promise.all(Array.from({length:8},()=>auth.verifyCombined(phantom(c),origin,'devnet')));
  assert.equal(results.filter(Boolean).length,1);
  assert.equal((await auth.session(results.find(Boolean).token)).wallet,wallet);
});
test('Phantom rejects reusable sessions, wrong signer, stale/future time, chain, cluster and origin', async t => {
  const auth=await setup(t); assert.equal(typeof auth.prepareCombined,'function');
  const c=await auth.prepareCombined('phantom-connect',origin,'devnet');
  for(const edit of [{app_url:origin+'/'}, {app_url:c.appUrl+'&extra=1'}, {app_url:c.appUrl.replace('funded.vip','evil.test')}, {timestamp:Math.floor(Date.now()/1000)-600}, {timestamp:Math.floor(Date.now()/1000)+60}, {timestamp:'123'}, {chain:'ethereum'}, {cluster:'mainnet-beta'}]) assert.equal(await auth.verifyCombined(phantom(c,edit),origin,'devnet'),null);
  assert.equal(await auth.verifyCombined(phantom(c,{},nacl.sign.keyPair()),origin,'devnet'),null);
  assert.ok(await auth.verifyCombined(phantom(c),origin,'devnet'));
});
test('expired combined challenge never issues a session', async t => {
  const auth=await setup(t); assert.equal(typeof auth.prepareCombined,'function');
  const c=await auth.prepareCombined('siws',origin,'devnet'); const proof=siws(c);
  const now=Date.now; Date.now=()=>now()+300001;
  try { assert.equal(await auth.verifyCombined(proof,origin,'devnet'),null); } finally {Date.now=now;}
});

async function routeSetup(t, admin = false) {
  const auth = await setup(t);
  const jwt = createAdminJwt({cluster:'devnet',env:{FUNDED_ADMIN_WALLETS:admin ? wallet : ''}});
  const routes = createReferralIdentityRoutes({referralAuth:auth, solanaCluster:'devnet',
    body:async req=>req.input, requestCookieUrl:()=>origin+'/', adminJwt:jwt,
    respond:(res,status,data)=>Object.assign(res,{status,data})});
  return {auth,jwt,async call(path,input,requestOrigin=origin) {
    const res={headers:{},setHeader(key,value){this.headers[key]=value;}};
    const handled = await routes({method:'POST',input,headers:{origin:requestOrigin,host:'funded.vip'},socket:{encrypted:true}},res,new URL(path,origin),'test');
    return {...res,handled};
  }};
}
test('combined routes set existing secure session cookies and preserve admin authorization boundary', async t => {
  for(const admin of [false,true]) {
    const r=await routeSetup(t,admin);
    const prepared=await r.call('/api/referrals/session/combined/prepare',{kind:'phantom-connect',cluster:'mainnet-beta',origin:'https://evil.test'});
    assert.equal(prepared.handled,true); assert.equal(prepared.status,200); assert.equal(prepared.data.cluster,'devnet'); assert.equal(prepared.data.origin,origin);
    const result=await r.call('/api/referrals/session/combined/verify',phantom(prepared.data));
    assert.equal(result.status,200); assert.equal(result.data.authenticated,true); assert.equal(result.data.admin,admin); assert.equal(result.data.token,undefined);
    const cookies=result.headers['set-cookie'];
    assert.match(cookies[0],/^funded_referral_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=3600; Secure$/);
    const token=cookies[0].split(';')[0].split('=')[1]; assert.equal((await r.auth.session(token)).wallet,wallet);
    if(admin) assert.equal(r.jwt.verify(cookies[1].split(';')[0].split('=')[1]).wallet,wallet);
    else assert.match(cookies[1],/richpad_admin=;.*Max-Age=0/);
    const replay=await r.call('/api/referrals/session/combined/verify',phantom(prepared.data));
    assert.equal(replay.status,401); assert.equal(replay.headers['set-cookie'],undefined);
  }
});
test('both combined routes reject foreign or missing origin and invalid proofs never set cookies', async t => {
  const r=await routeSetup(t);
  const c=await r.call('/api/referrals/session/combined/prepare',{kind:'siws'}); assert.equal(c.handled,true);
  for(const o of ['https://evil.test','', 'null']) for(const path of ['prepare','verify']) {
    const res=await r.call('/api/referrals/session/combined/'+path, path==='verify'?siws(c.data):{kind:'siws'},o);
    assert.equal(res.status,403); assert.equal(res.headers['set-cookie'],undefined);
  }
  const bad=await r.call('/api/referrals/session/combined/verify',{...siws(c.data),signature:'wrong'});
  assert.equal(bad.status,401); assert.equal(bad.headers['set-cookie'],undefined);
  const good=await r.call('/api/referrals/session/combined/verify',siws(c.data)); assert.equal(good.status,200);
  assert.equal((await r.call('/api/referrals/session/combined/prepare',{kind:'unknown'})).status,400);
});
