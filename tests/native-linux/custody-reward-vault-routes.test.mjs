// Actual isolated app and identity/custody HTTP. Deterministic QA wallets and
// synthetic native source facts only; no real keys or live financial send.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyIsolatedNativeFixture} from '../helpers/custody-isolated-native-fixture.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth,requireOwnedReferralAuth} from '../../server/referral-auth.mjs';
import {createCustodyRewardVaultRoutes} from '../../server/routes/custody-reward-vault.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';

const path='/api/custody/reward-vault/',pair=seed=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed));
const message=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'custody-public-route-')),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token');
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 const calls=[];let service;
 const server=createServer((req,res)=>{calls.push(req.url);if(service)void service.handle(req,res);else{res.writeHead(503);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${server.address().port}/`;
 t.after(async()=>{if(service){service.stop();await service.drain();}await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
 const f=await custodyIsolatedNativeFixture(t,{walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:tokenFile},selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
 service=await createCustodyResidentService({custodyResident:f.custodyOwner});
 const p=await f.prepare(),mint=p.request.sources[0].mint;
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:p.request.adapter.input.blockhash,lastValidBlockHeight:200}});
 const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration}),auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true}),clients=[],routes=[];
 let bodyCalls=0,bodyWork=async req=>req.input;
 function makeClient(){const client=createCustodyResidentClient({store:f.appStore,generation:f.appGeneration});clients.push(client);return client;}
 function makeRoutes(client=makeClient(),options={}){const route=createCustodyRewardVaultRoutes({store:f.appStore,generation:f.appGeneration,custodyClient:client,walletReferralClient:identity,referralAuth:auth,body:async req=>{bodyCalls++;return bodyWork(req);},respond:(res,status,data)=>Object.assign(res,{status,data}),...options});routes.push(route);return route;}
 const route=makeRoutes();
 t.after(async()=>{for(const r of routes)r.stop();for(const c of clients)c.stop();identity.stop();await Promise.all([...routes.map(r=>r.drain()),...clients.map(c=>c.drain()),identity.drain()]);});
 async function login(seed=31){const k=pair(seed),wallet=bs58.encode(k.publicKey),challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),bytes=Buffer.from(message(challenge.input,wallet));const result=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))},origin,'devnet');assert(result?.token);return result.token;}
 async function call(action,input,{cookie='',method='POST',requestOrigin=origin,selectedRoute=route}={}){const res={headers:{},setHeader(name,value){this.headers[name]=value;}};assert.equal(await selectedRoute.handle({method,input,headers:{origin:requestOrigin,cookie:cookie?'funded_referral_session='+cookie:''}},res,new URL(path+action,origin)),true);assert.equal(res.headers['cache-control'],'no-store');return res;}
 return{...f,p,mint,route,identity,auth,calls,login,call,makeRoutes,makeClient,get bodyCalls(){return bodyCalls;},setBody:work=>{bodyWork=work;}};
}

test('actual creator route prepares unsigned data and recovers an existing preparation without recreating a miss',async t=>{
 const f=await fixture(t),cookie=await f.login();
 const result=await f.call('prepare',{mint:f.mint},{cookie});assert.equal(result.status,200);
 const prepared=result.data;assert.equal(prepared.kind,'reward-vault');assert.equal(prepared.financialAdmission,false);assert.deepEqual(prepared.walletSigners,[]);assert.equal(typeof prepared.unsignedTransactionBase64,'string');
 const other=f.makeRoutes();const recovered=await f.call('recover',{mint:f.mint,preparationId:prepared.preparationId},{cookie,selectedRoute:other});assert.equal(recovered.status,200);assert.equal(recovered.data.preparationId,prepared.preparationId);assert.equal(recovered.data.status,'prepared');assert.equal(recovered.data.transactionBase64,undefined);assert.equal(recovered.data.unsignedTransactionBase64,undefined);
 const before=f.calls.length;const wrong=await f.call('execute',{mint:f.mint,preparationId:'0'.repeat(64)},{cookie});assert.equal(wrong.status,503);assert.deepEqual(f.calls.slice(before),['/custody/inspect-preparation']);
 const absent=await f.prepare(23),absentMint=absent.request.sources[0].mint;
 const missed=await f.call('recover',{mint:absentMint,preparationId:'1'.repeat(64)},{cookie});assert.equal(missed.status,503);assert.equal(missed.data.originalOnly,true);
 const count=(await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n;assert.equal(count,1,'Recovery miss must not create an unsigned preparation.');
});

test('actual route rejects origin query wrong creator and unowned mint before custody dependencies',async t=>{
 const f=await fixture(t),cookie=await f.login(),wrong=await f.login(32),before=f.calls.length,bodies=f.bodyCalls;
 for(const[action,options,status]of [['prepare?mint=other',{cookie},404],['prepare',{cookie,requestOrigin:'https://foreign.invalid'},403],['prepare',{cookie,method:'GET'},404],['prepare/extra',{cookie},404]])assert.equal((await f.call(action,{mint:f.mint},options)).status,status);
 assert.equal(f.bodyCalls,bodies);assert.equal(f.calls.length,before);
 const copiedMint=bs58.encode(pair(90).publicKey);await f.appStore.update(state=>{state.launches[copiedMint]={mint:copiedMint,creatorWallet:bs58.encode(pair(31).publicKey),financialAdmission:true};});
 for(const[input,selectedCookie,status]of [[{mint:f.mint},'',401],[{mint:f.mint},wrong,403],[{mint:copiedMint},cookie,403],[{mint:f.mint,wallet:bs58.encode(pair(31).publicKey)},cookie,503]])assert.equal((await f.call('prepare',input,{cookie:selectedCookie})).status,status);
 assert.equal(f.calls.length,before,'Rejected public access cannot reach private preparation.');
});

test('actual route pins referral auth identity client and joins stopped request before any financial work',async t=>{
 const f=await fixture(t),cookie=await f.login();
 assert.equal(requireOwnedReferralAuth(f.auth,{store:f.appStore,walletReferralClient:f.identity}),f.auth);
 assert.throws(()=>f.makeRoutes(f.makeClient(),{referralAuth:{...f.auth}}),/actual|owned/i);
 const otherIdentity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration});t.after(async()=>{otherIdentity.stop();await otherIdentity.drain();});assert.throws(()=>f.makeRoutes(f.makeClient(),{walletReferralClient:otherIdentity}),/client owner/i);
 const entered=Promise.withResolvers(),release=Promise.withResolvers();f.setBody(async req=>{entered.resolve();await release.promise;return req.input;});
 const before=f.calls.length,work=f.call('prepare',{mint:f.mint},{cookie});await entered.promise;f.route.stop();let drained=false;const draining=f.route.drain().then(()=>{drained=true;});await new Promise(setImmediate);assert.equal(drained,false);release.resolve();assert.equal((await work).status,503);await draining;assert.equal(drained,true);assert.equal(f.calls.length,before);
 assert.equal((await f.call('prepare',{mint:f.mint},{cookie})).status,503);assert.equal(f.calls.length,before);
});

test('actual route refuses changed selected app release before private preparation traffic',async t=>{
 const f=await fixture(t),cookie=await f.login(),before=f.calls.length;
 f.appEnv.FUNDED_SIGNER_URL='http://changed.invalid/';
 assert.equal((await f.call('prepare',{mint:f.mint},{cookie})).status,503);assert.equal(f.calls.length,before);
});

test('actual route drain retains a blocked identity SQL read and refuses its late result',async t=>{
 const f=await fixture(t),cookie=await f.login(),lock=await f.control.connect(),before=f.calls.length;let work;
 try{
  await lock.query('BEGIN');await lock.query('LOCK TABLE auth_records IN ACCESS EXCLUSIVE MODE');
  work=f.call('prepare',{mint:f.mint},{cookie});
  let waiting=false;for(let n=0;n<200;n++){waiting=(await f.control.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='isolation_app' AND wait_event_type='Lock' AND query LIKE '%FROM auth_records%') AS waiting")).rows[0].waiting;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(waiting,true,'Actual app identity read must enter its SQL dependency.');
  f.route.stop();let drained=false;const draining=f.route.drain().then(()=>{drained=true;});await new Promise(setImmediate);assert.equal(drained,false);
  await lock.query('COMMIT');assert.equal((await work).status,503);await draining;assert.equal(drained,true);assert.equal(f.calls.length,before);
 }finally{await lock.query('ROLLBACK').catch(()=>{});lock.release();if(work)await work;}
});
