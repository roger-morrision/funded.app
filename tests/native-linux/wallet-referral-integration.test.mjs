// Real factory-owned app/writer and identity HTTP; synthetic wallets/native RPC.
// The authoritative public reset preview remains read-only throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {createWalletReferralResidentHttp} from '../../server/wallet-referral-http.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {createReferralIdentityRoutes} from '../../server/routes/referral-identity.mjs';
import {createAdminJwt} from '../../server/admin-jwt.mjs';
import {createDevnetResetPreviewBoundary} from '../../server/devnet-reset-preview.mjs';
import {connectWalletWithCombinedSignIn,prepareCombinedWalletSignIn,redeemPhantomConnectSignIn} from '../../wallet-combined-signin.js';
import {walletReferralState} from '../../src/features/referrals/signin-state.js';
import {createWalletReferralResident} from '../../server/wallet-referral-resident.mjs';
import {requireOwnedWalletReferralIdentityRepository} from '../../server/postgres-store.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';

const origin='https://funded.vip',cluster='devnet',pair=n=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(n));
const address=k=>bs58.encode(k.publicKey),adminWallet=address(pair(81));
const message=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'wallet-identity-http-')),tokenFile=join(directory,'token'),token='public-qa-only-identity-token-'+('a'.repeat(40));await writeFile(tokenFile,token+'\n',{mode:0o600});
 const calls=[];let service,dropRedeem=false;
 const server=createServer(async(req,res)=>{
  calls.push(req.url);
  if(dropRedeem&&req.url==='/identity/wallet-referrals/redeem'){dropRedeem=false;res.end=()=>res.destroy();}
  if(!service||!await service.handle(req,res)){res.writeHead(404);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${server.address().port}/`;
 t.after(async()=>{if(service){service.stop();await service.drain();}await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
 const f=await devnetCustodyFixture(t,{walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:tokenFile}});
 service=createWalletReferralResidentHttp({custodyResident:f.custodyOwner});const client=createWalletReferralClient({store:f.appStore,generation:f.appGeneration});
 t.after(async()=>{client.stop();await client.drain();});
 const auth=createReferralAuth(f.appStore,{walletReferralClient:client,requireWalletReferralIdentity:true});let cookie=null,last;
 const jwt=createAdminJwt({cluster,env:{FUNDED_ADMIN_WALLETS:adminWallet}});
 const routes=createReferralIdentityRoutes({referralAuth:auth,solanaCluster:cluster,body:async req=>req.input,
  requestCookieUrl:()=>origin+'/',referralSession:()=>auth.session(cookie),store:f.appStore,adminJwt:jwt,
  respond:(res,status,data)=>Object.assign(res,{status,data})});
 async function call(path,input){
  const res={headers:{},setHeader(name,value){this.headers[name]=value;}};
  const handled=await routes({method:input===undefined?'GET':'POST',input,headers:{origin,host:'funded.vip'},socket:{encrypted:true}},res,new URL(path,origin),'identity-test');
  assert.equal(handled,true);last=res;
  const set=res.headers['set-cookie']?.find(c=>c.startsWith('funded_referral_session='));if(set)cookie=set.split(';')[0].split('=')[1];return res;
 }
 const request=async(path,options)=>{const res=await call(path,options?.body);return{available:res.status===200,data:res.data};};
 const complete=async body=>{const res=await call('/api/referrals/session/combined/verify',body);if(res.status!==200)throw Error(res.data.error);return res.data;};
 return {...f,client,auth,service,endpoint,token,calls,call,request,complete,get last(){return last;},get cookie(){return cookie;},useCookie:value=>{cookie=value;},dropNextRedeem(){dropRedeem=true;}};
}
async function siws(f,k,referralCode=null){
 let prompts=0,proof;const wallet=address(k),provider={isConnected:false,publicKey:null,signTransaction:()=>assert.fail('No transaction signing')};
 provider.signIn=async input=>{prompts++;provider.isConnected=true;provider.publicKey={toBase58:()=>wallet};const bytes=Buffer.from(message(input,wallet));return{account:{address:wallet,publicKey:k.publicKey},signedMessage:bytes,signature:nacl.sign.detached(bytes,k.secretKey),signatureType:'ed25519'};};
 const result=await connectWalletWithCombinedSignIn({provider,request:f.request,complete:body=>{proof=body;return f.complete(body);},origin,cluster,
  referralContext:{referralCode,referralSource:referralCode?'telegram':null},connect:()=>assert.fail('Second wallet prompt')});
 assert.equal(prompts,1);assert.equal(result.authenticated,true);return{proof,result};
}

test('actual identity HTTP and app reader seal first touch from one SIWS prompt before issuing the existing cookie',async t=>{
 const f=await fixture(t);
 for(const authorization of[undefined,'Bearer wrong-token']){const r=await fetch(f.endpoint+'identity/wallet-referrals/prepare',{method:'POST',headers:{...(authorization?{authorization}:{}),'content-type':'application/json'},body:'{}'});assert.equal(r.status,401);}
 for(const[body,status]of[['{',400],['x'.repeat(20000),413]]){const r=await fetch(f.endpoint+'identity/wallet-referrals/prepare',{method:'POST',headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},body});assert.equal(r.status,status);}
 assert.equal((await f.control.query("SELECT count(*)::int AS count FROM funded_private.sealed_entities WHERE bucket='walletAttributionChallenges'")).rows[0].count,0);
 await siws(f,pair(81));const first=f.last.data,ownCode=first.walletReferral.registration.code;
 assert.equal(first.walletReferral.attribution.lockedNone,true);assert.equal(first.admin,true);assert.match(f.last.headers['set-cookie'][0],/HttpOnly; SameSite=Lax; Path=\/; Max-Age=604800; Secure/);
 assert.equal((await f.auth.session(f.cookie)).wallet,adminWallet);
 const session=await f.auth.session(f.cookie);assert.deepEqual(session.walletIdentityEpoch,f.client.sessionContext());
 const display=(await f.call('/api/referrals/session')).data;assert.equal(display.walletReferral.registration.code,ownCode);assert.equal(walletReferralState(display,adminWallet).attribution,null);assert.equal(JSON.stringify(display).includes('walletCommitmentHash'),false);
 const reused={isConnected:true,publicKey:{toBase58:()=>adminWallet},signTransaction(){},signIn:()=>assert.fail('Current private session requested another wallet approval')};
 assert.equal((await connectWalletWithCombinedSignIn({provider:reused,request:f.request,origin,cluster})).authenticated,true);
 for(const marker of[undefined,{...session.walletIdentityEpoch,generationIdentityDigest:'f'.repeat(64)}]){
  const token=(marker?'o':'l').repeat(43),hash=createHash('sha256').update(token).digest('hex');
  await f.appStore.authPut('referral-session',hash,{wallet:adminWallet,createdAt:Date.now(),expiresAt:Date.now()+60000,...(marker?{walletIdentityEpoch:marker}:{})},Date.now()+60000);
  f.useCookie(token);assert.equal((await f.call('/api/referrals/session')).data.authenticated,false);
 }
 const next=await siws(f,pair(82),ownCode),chosen=f.last.data.walletReferral.attribution;
 assert.equal(chosen.inviterCode,ownCode);assert.equal(chosen.inviterWallet,adminWallet);assert.equal(chosen.source,'telegram');assert.equal(f.last.data.admin,false);
 const replay=await f.call('/api/referrals/session/combined/verify',next.proof);assert.equal(replay.status,401);assert.equal(replay.headers['set-cookie'],undefined);
 await siws(f,pair(82));assert.deepEqual(f.last.data.walletReferral.attribution,chosen);
 for(const action of['session','registration','attribution'])for(const phase of['prepare','verify'])assert.equal((await f.call(`/api/referrals/${action}/${phase}`,{wallet:address(pair(82)),useWalletSession:true})).status,503);
 await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='walletAttributionRedemptions'"),/permission/i);
 const publicBoundary=createDevnetResetPreviewBoundary({env:f.appEnv,handle:()=>assert.fail('Preview forwarded a mutating auth request')});
 let status,body;publicBoundary({method:'POST',url:'/api/referrals/session/combined/prepare'},{writeHead:n=>{status=n;},end:value=>{body=JSON.parse(value);}});assert.equal(status,503);assert.equal(body.financialAdmission,false);
 assert.equal((await fetch(f.endpoint+'custody/contributions/sign',{method:'POST',body:'{}'})).status,404);
});

test('actual identity HTTP redeems the exact Phantom referral URL once and selected Mainnet auth stays unavailable',async t=>{
 const f=await fixture(t),k=pair(83),wallet=address(k),c=await prepareCombinedWalletSignIn(f.request,'phantom-connect',origin,cluster,{referralCode:null,referralSource:null});
 assert.match(c.appUrl,/walletAuthNonce=[a-f0-9]{48}&walletReferralBinding=[a-f0-9]{64}$/);
 const session={publicKey:wallet,session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:c.appUrl,chain:'solana',cluster,timestamp:Math.floor(Date.now()/1000)})),k.secretKey))};
 const output=await Promise.all(Array.from({length:5},()=>redeemPhantomConnectSignIn({session,challenge:c,complete:async input=>{
  const r=await f.call('/api/referrals/session/combined/verify',input);return r.status===200?r.data:{authenticated:false};
 },origin,cluster}).catch(()=>null)));
 assert.equal(output.filter(Boolean).length,1);assert.equal((await f.auth.session(f.cookie)).wallet,wallet);
 await assert.rejects(f.auth.prepareCombined('siws',origin,'mainnet-beta'),/Devnet-only/);
 const reference=f.appEnv.FUNDED_WALLET_IDENTITY_TOKEN_FILE;f.appEnv.FUNDED_WALLET_IDENTITY_TOKEN_FILE='/unopened/drifted-identity-token';
 try{await assert.rejects(f.client.prepare({kind:'siws',origin,referralCode:null,referralSource:null}),/configuration|changed|differs/i);}finally{f.appEnv.FUNDED_WALLET_IDENTITY_TOKEN_FILE=reference;}
 const before=f.calls.length;f.client.stop();await assert.rejects(async()=>f.client.prepare({kind:'siws',origin,referralCode:null,referralSource:null}),/stopped/);assert.equal(f.calls.length,before);
});

test('a lost identity HTTP acknowledgement never retries redemption or issues a cookie after the committed proof',async t=>{
 const f=await fixture(t),k=pair(84),c=await prepareCombinedWalletSignIn(f.request,'siws',origin,cluster),bytes=Buffer.from(message(c.input,address(k)));
 const proof={challengeId:c.challengeId,kind:'siws',wallet:address(k),signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))};
 f.dropNextRedeem();const failed=await f.call('/api/referrals/session/combined/verify',proof);assert.equal(failed.status,503);assert.equal(failed.headers['set-cookie'],undefined);assert.equal(f.cookie,null);
 assert.equal(f.calls.filter(path=>path==='/identity/wallet-referrals/redeem').length,1);
 assert.equal((await f.control.query("SELECT count(*)::int AS count FROM funded_private.sealed_entities WHERE bucket='walletAttributionRedemptions'")).rows[0].count,1);
 assert.equal((await f.call('/api/referrals/session/combined/verify',proof)).status,401);
});

test('actual identity producer owns global drain before its first PostgreSQL current check and denies new roots',async t=>{
 const f=await fixture(t),producer=createWalletReferralResident({custodyResident:f.custodyOwner}),repository=requireOwnedWalletReferralIdentityRepository(f.writerStore);
 const lock=await f.control.connect();await lock.query('BEGIN');await lock.query('LOCK TABLE funded_private.generation_registry IN ACCESS EXCLUSIVE MODE');
 const input={kind:'siws',origin,referralCode:null,referralSource:null},pending=producer.prepare(input);let drain;
 try{
  let blocked=false;const deadline=Date.now()+5000;
  while(Date.now()<deadline){blocked=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND usename='isolation_writer' AND wait_event_type='Lock') AS blocked")).rows[0].blocked;if(blocked)break;await new Promise(resolve=>setTimeout(resolve,20));}
  assert(blocked,'Actual identity writer must wait on the controlled SQL lock.');assert(processLifecycle.stats().active>0,'Accepted identity producer must be tracked before its first current-check await.');
  processLifecycle.sealRoots(['operation']);let drained=false;drain=processLifecycle.drain(['operation']).then(()=>{drained=true;});await new Promise(setImmediate);assert.equal(drained,false);
  await assert.rejects(producer.prepare(input),{code:'PROCESS_ADMISSION_CLOSED'});
  await assert.rejects(repository.prepare({...input,binding:{generationId:f.policy.generation.generationId,generationIdentityDigest:f.generation.publicDescriptor().generationIdentityDigest}}),{code:'PROCESS_ADMISSION_CLOSED'});
 }finally{await lock.query('ROLLBACK');lock.release();await pending.catch(()=>{});if(drain)await drain;}
 assert.match((await pending).challengeId,/^[A-Za-z0-9_-]{43}$/);
});
