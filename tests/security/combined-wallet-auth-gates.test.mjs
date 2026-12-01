import {readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {apiEntrypointFixture} from '../readiness/api-entrypoint-fixture.mjs';
import {mainnetMutationBlocked} from '../../server/network-write-policy.mjs';

const paths=['/api/referrals/session/combined/prepare','/api/referrals/session/combined/verify'];
test('combined authentication is non-program identity while Mainnet financial writes remain blocked',()=>{
  for(const path of paths){
    assert.equal(mainnetMutationBlocked('devnet','POST',path,{}),false);
    assert.equal(mainnetMutationBlocked('mainnet-beta','POST',path,{}),true);
    assert.equal(mainnetMutationBlocked('mainnet-beta','POST',path,{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}),false);
  }
  assert.equal(mainnetMutationBlocked('mainnet-beta','POST','/api/launches',{FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'}),true);
});
test('actual private API gateway admits combined sign-in only with origin-bound valid proof',async t=>{
  const fixture=await apiEntrypointFixture(t,{privateApi:true});
  const origin=await fixture.listening();
  const post=async(path,body,requestOrigin=origin)=>{
    const response=await fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',origin:requestOrigin},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    return {status:response.status,body:await response.json(),cookies:response.headers.getSetCookie()};
  };
  const prepared=await post(paths[0],{kind:'phantom-connect'});
  assert.equal(prepared.status,200,'combined prepare must pass the private API gateway');
  assert.equal(prepared.body.origin,origin); assert.equal(prepared.body.cluster,'devnet');
  const pair=nacl.sign.keyPair();
  const session=bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:prepared.body.appUrl,timestamp:Math.floor(Date.now()/1000),chain:'solana',cluster:'devnet'})),pair.secretKey));
  const proof={challengeId:prepared.body.challengeId,kind:'phantom-connect',wallet:bs58.encode(pair.publicKey),session};
  for(const path of paths){const wrong=await post(path,path===paths[0]?{kind:'siws'}:proof,'https://evil.test');assert.equal(wrong.status,403);assert.deepEqual(wrong.cookies,[]);}
  const invalid=await post(paths[1],{...proof,session:'invalid'});assert.equal(invalid.status,401);assert.deepEqual(invalid.cookies,[]);
  const verified=await post(paths[1],proof);assert.equal(verified.status,200);assert.equal(verified.body.authenticated,true);
  assert.match(verified.cookies[0],/^funded_referral_session=.*HttpOnly/);
  const replay=await post(paths[1],proof);assert.equal(replay.status,401);assert.deepEqual(replay.cookies,[]);
  const privateResult=await post('/api/private-gateway-probe',{});assert.equal(privateResult.status,401);assert.equal(privateResult.body.error,'API authorization required.');
  assert.equal(fixture.financialRpc,0);
});

test('PostgreSQL auth allowlist accepts the combined challenge namespace',async()=>{
  const schema=await readFile(new URL('../../db/schema.sql',import.meta.url),'utf8');
  const rule=schema.match(/ADD CONSTRAINT auth_records_kind_check\s+CHECK \(kind IN \(([^)]+)\)/)?.[1];
  assert.ok(rule,'authentication namespace constraint must remain explicit');
  const accepted=[...rule.matchAll(/'([^']+)'/g)].map(m=>m[1]);
  for(const kind of ['session','oauth','referral-challenge','referral-session','referral-combined-challenge'])assert.ok(accepted.includes(kind),`${kind} must be accepted by deployed PostgreSQL`);
});
