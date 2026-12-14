// Real SQL role/transaction behavior with synthetic wallet keys. This does not
// grant a factory writer, source membership, financial authority or live auth.
import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {devnetIsolationFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {createWalletReferralIdentityRepository} from '../../server/postgres/wallet-referral-identities.mjs';
const origin='https://funded.vip',binding={generationId:'devnet-isolation-testing',generationIdentityDigest:'a'.repeat(64)};
const pair=n=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(n));
function proof(c,k){const wallet=bs58.encode(k.publicKey),i=c.input,bytes=Buffer.from(`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`);return{challengeId:c.challengeId,kind:'siws',wallet,signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey)),signatureType:'ed25519'};}
test('actual private SQL consumes wallet referral proof once and atomically seals code and first touch',async t=>{
 const f=await devnetIsolationFixture(t),repo=createWalletReferralIdentityRepository({pool:f.writer,ensureReady:async()=>{},assertOwned(){},assertIsolation:client=>assertDevnetPostgresIsolation(client,{policy:f.policy,component:'custody'})});
 t.after(async()=>{repo.stop();await repo.drain();});
 const prepare=edits=>repo.prepare({binding,kind:'siws',origin,referralCode:null,referralSource:null,...edits});
 const a=pair(81),b=pair(82),challenge=await prepare(),signed=proof(challenge,a);
 assert.equal(await repo.redeem({binding,origin,input:{...signed,signature:bs58.encode(new Uint8Array(64))}}),null);
 const results=await Promise.all(Array.from({length:5},()=>repo.redeem({binding,origin,input:signed}))),first=results.filter(Boolean);assert.equal(first.length,1);
 const registration=first[0].walletReferral.registration;assert.equal(first[0].walletReferral.attribution.lockedNone,true);assert.equal(registration.wallet,signed.wallet);
 const next=await prepare({referralCode:registration.code,referralSource:'telegram'}),accepted=await repo.redeem({binding,origin,input:proof(next,b)});
 assert.equal(accepted.walletReferral.attribution.inviterWallet,signed.wallet);assert.equal(accepted.walletReferral.attribution.inviterCode,registration.code);
 const retry=await prepare(),repeat=await repo.redeem({binding,origin,input:proof(retry,b)});assert.deepEqual(repeat.walletReferral.attribution,accepted.walletReferral.attribution,'Later no-referral sign-in cannot overwrite sealed first touch.');
 const rows=(await f.writer.query("SELECT bucket,entity_key,payload FROM funded_private.sealed_entities WHERE bucket=ANY($1::text[])",[['walletAttributionChallenges','walletAttributionRedemptions','referralCodes','referralWallets','referralAttributions']])).rows;
 assert.equal(rows.filter(r=>r.bucket==='walletAttributionRedemptions').length,3);assert.equal(rows.filter(r=>r.bucket==='referralWallets').length,2);assert.equal(rows.filter(r=>r.bucket==='referralAttributions').length,2);
 assert(rows.filter(r=>r.bucket==='walletAttributionRedemptions').every(r=>r.payload.proof.signature&&r.payload.walletCommitmentHash));
 await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='walletAttributionRedemptions'"),/permission/i);
 await assert.rejects(prepare({binding:{...binding,generationIdentityDigest:'b'.repeat(64)},referralCode:registration.code,referralSource:'direct'}),/generation/i);
});
test('actual private wallet identity transaction rolls back when stopped during final isolation check',async t=>{
 const f=await devnetIsolationFixture(t);let checks=0,repo;
 repo=createWalletReferralIdentityRepository({pool:f.writer,ensureReady:async()=>{},assertOwned(){},assertIsolation:async client=>{await assertDevnetPostgresIsolation(client,{policy:f.policy,component:'custody'});if(++checks===2)repo.stop();}});
 t.after(async()=>{repo.stop();await repo.drain();});
 await assert.rejects(repo.prepare({binding,kind:'siws',origin,referralCode:null,referralSource:null}),/ownership unavailable/);
 assert.equal((await f.writer.query("SELECT count(*)::int AS count FROM funded_private.sealed_entities WHERE bucket='walletAttributionChallenges'")).rows[0].count,0);
});
test('actual committed wallet challenge survives lost acknowledgement and its repository cannot retry',async t=>{
 const f=await devnetIsolationFixture(t);
 const pool={async connect(){const client=await f.writer.connect();return{release:()=>client.release(),async query(sql,...args){const result=await client.query(sql,...args);if(sql==='COMMIT')throw Error('Synthetic lost commit acknowledgement');return result;}};}};
 const repo=createWalletReferralIdentityRepository({pool,ensureReady:async()=>{},assertOwned(){},assertIsolation:client=>assertDevnetPostgresIsolation(client,{policy:f.policy,component:'custody'})});
 t.after(async()=>{repo.stop();await repo.drain();});
 const input={binding,kind:'siws',origin,referralCode:null,referralSource:null};await assert.rejects(repo.prepare(input),/lost commit acknowledgement/);
 assert.equal((await f.writer.query("SELECT count(*)::int AS count FROM funded_private.sealed_entities WHERE bucket='walletAttributionChallenges'")).rows[0].count,1);
 await assert.rejects(repo.prepare(input),/ownership unavailable/);
 assert.equal((await f.writer.query("SELECT count(*)::int AS count FROM funded_private.sealed_entities WHERE bucket='walletAttributionChallenges'")).rows[0].count,1);
});
