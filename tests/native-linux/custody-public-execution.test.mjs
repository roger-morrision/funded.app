// Real public/private loopback HTTP, SIWS, isolated PostgreSQL and readonly QA
// authority. Native effects stay inside one deterministic synthetic QA bank.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {readJsonBody} from '../../server/request-body.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';

const pair=seed=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed));
const message=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'custody-public-execution-')),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token');
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 let service;const calls=[],privateServer=createServer((req,res)=>{calls.push(req.url);if(service)void service.handle(req,res);else{res.writeHead(503);res.end();}});
 await new Promise(resolve=>privateServer.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${privateServer.address().port}/`;
 t.after(async()=>{if(service){service.stop();await service.drain();}await new Promise(resolve=>privateServer.close(resolve));await rm(directory,{recursive:true,force:true});});
 const f=await custodySourcePhysicalFixture(t,{walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:tokenFile},selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
 assert.equal(f.appEnv.FUNDED_SIGNER_URL,endpoint,'Physical fixture must pin selected app references before generation configuration hashing.');
 service=await createCustodyResidentService({custodyResident:f.custodyOwner});
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:f.request.adapter.input.blockhash,lastValidBlockHeight:f.request.adapter.input.lastValidBlockHeight}});
 let sends=0,bankWire;
 f.connection.sendRawTransaction=async(bytes,options)=>{assert.deepEqual(options,{skipPreflight:false,maxRetries:0,preflightCommitment:'finalized'});sends++;assert.equal(sends,1,'Only one physical QA bank transport is permitted.');bankWire=Buffer.from(bytes).toString('base64');assert.equal(decodeCustodyWire(bankWire).messageHash,f.saved.row.messageHash,'Transport must use the exact initially reserved original.');const row=await f.journal.readOriginal(f.scope);assert.equal(row.original.transactionBase64,bankWire,'Exact signed bytes must be durable before transport.');assert.equal(row.transport.status,'reserved');assert.equal(decodeCustodyWire(bankWire).signatures.length,1);return f.landVault(bankWire).signature;};
 const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration}),auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true}),routes=[];
 const makeRoute=()=>{const route=createAppCustodyRuntime({store:f.appStore,generation:f.appGeneration,walletReferralClient:identity,referralAuth:auth,body:req=>readJsonBody(req,{maxBytes:8192,timeoutMs:2000}),respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});for(const action of ['prepare','execute','recover'])assert.equal(route.publicPost('/api/custody/reward-vault/'+action),true);assert.equal(route.publicPost('/api/custody/reward-vault/unknown'),false);routes.push(route);return route;};
 let route=makeRoute();const publicServer=createServer((req,res)=>{void route.handle(req,res,new URL(req.url,origin)).then(handled=>{if(!handled){res.writeHead(404);res.end();}});});await new Promise(resolve=>publicServer.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>publicServer.close(resolve));for(const r of routes)r.stop();identity.stop();await Promise.all([...routes.map(r=>r.drain()),identity.drain()]);});
 async function login(seed=31){const k=pair(seed),wallet=bs58.encode(k.publicKey),challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),bytes=Buffer.from(message(challenge.input,wallet));const result=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))},origin,'devnet');assert(result?.token);return result.token;}
 async function call(action,input,cookie=''){const response=await fetch(`http://127.0.0.1:${publicServer.address().port}/api/custody/reward-vault/`+action,{method:'POST',headers:{origin,'content-type':'application/json',cookie:cookie?'funded_referral_session='+cookie:''},body:JSON.stringify(input)});assert.equal(response.headers.get('cache-control'),'no-store');return{status:response.status,data:await response.json()};}
 return{...f,calls,login,call,rehydrate:()=>{route=makeRoute();},get sends(){return sends;},get bankWire(){return bankWire;},get keyOpens(){return f.keyOpens;}};
}
const noPrivateBytes=value=>{assert.equal(value.financialAdmission,false);assert(!/transactionBase64|unsignedTransactionBase64|messageBase64|walletContributions|signerInvocations|secretKey/.test(JSON.stringify(value)));};
test('creator public HTTP executes exact paid setup through private authority and terminal SQL once',async t=>{
 const f=await fixture(t),cookie=await f.login(),mint=f.request.sources[0].mint;
 const prepared=await f.call('prepare',{mint},cookie);assert.equal(prepared.status,200,JSON.stringify(prepared.data));assert.equal(prepared.data.messageHash,f.saved.row.messageHash);assert.equal(decodeCustodyWire(prepared.data.unsignedTransactionBase64).signatures.length,0);assert.deepEqual(prepared.data.walletSigners,[]);assert.equal(f.keyOpens,0);assert.equal(f.sends,0);
 const input={mint,preparationId:prepared.data.preparationId},executed=await f.call('execute',input,cookie);assert.equal(executed.status,200,JSON.stringify(executed.data));assert.equal(executed.data.transportState,'submitted');assert.equal(executed.data.terminalOutcome,null);assert.equal(executed.data.originalArchived,true);assert.equal(f.keyOpens,1);assert.equal(f.sends,1);noPrivateBytes(executed.data);
 const terminal=await f.call('recover',input,cookie);assert.equal(terminal.status,200,JSON.stringify(terminal.data));assert.equal(terminal.data.terminalOutcome,'succeeded');noPrivateBytes(terminal.data);
 const actual=(await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[f.saved.row.reservationId])).rows[0].payload;assert.equal(actual.original.transactionBase64,f.bankWire);assert.equal(actual.terminal.outcome,'succeeded');assert.equal(actual.signerInvocations.length,1);assert.equal(actual.contributions.length,1);assert.equal(actual.transport.status,'submitted');assert.equal(actual.original.signatures[0].signature,terminal.data.signature);
 f.rehydrate();for(const action of ['recover','recover']){const recovered=await f.call(action,input,cookie);assert.equal(recovered.status,200,JSON.stringify(recovered.data));assert.deepEqual(recovered.data,terminal.data);noPrivateBytes(recovered.data);}const executions=f.calls.filter(url=>url==='/custody/execute').length,duplicate=await f.call('execute',input,cookie);assert.equal(duplicate.status,200,JSON.stringify(duplicate.data));assert.deepEqual(duplicate.data,terminal.data);noPrivateBytes(duplicate.data);assert.equal(f.calls.filter(url=>url==='/custody/execute').length,executions,'Terminal duplicate must never request another private financial execution.');assert.equal(f.keyOpens,1);assert.equal(f.sends,1);
 assert(f.calls.includes('/custody/prepare'));assert(f.calls.includes('/custody/execute'));assert(f.calls.includes('/custody/recover'));
});


test('public execution rejects wrong wallet missing ID and absent sealed preparation before signing',async t=>{
 const f=await fixture(t),cookie=await f.login(),wrong=await f.login(32),mint=f.request.sources[0].mint,before=f.calls.length;
 assert.equal((await f.call('prepare',{mint},wrong)).status,403);assert.equal(f.calls.length,before);
 assert.equal((await f.call('execute',{mint},cookie)).status,503);assert.equal(f.calls.length,before,'Missing preparation ID cannot enter the private HTTP service.');
 const absent=await f.call('execute',{mint,preparationId:'1'.repeat(64)},cookie);assert.equal(absent.status,503);assert.deepEqual(f.calls.slice(before),['/custody/inspect-preparation']);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n,0,'Inspection must not create a sealed preparation.');
 const prepared=await f.call('prepare',{mint},cookie);assert.equal(prepared.status,200,JSON.stringify(prepared.data));const after=f.calls.length;
 assert.equal((await f.call('execute',{mint,preparationId:'0'.repeat(64)},cookie)).status,503);assert.deepEqual(f.calls.slice(after),['/custody/inspect-preparation']);assert.equal(f.keyOpens,0);assert.equal(f.sends,0);
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.original,undefined);assert.equal(row.signerInvocations?.length||0,0);
});

test('public current generation revocation blocks private work before authority key access',async t=>{
 const f=await fixture(t),cookie=await f.login(),mint=f.request.sources[0].mint,prepared=await f.call('prepare',{mint},cookie);assert.equal(prepared.status,200,JSON.stringify(prepared.data));
 await f.control.query("UPDATE funded_private.generation_registry SET payload=jsonb_set(payload,'{activeRuntimeReleaseDigest}',to_jsonb($1::text)) WHERE entity_key='active'",['f'.repeat(64)]);
 const before=f.calls.length;for(const action of ['execute','recover'])assert.equal((await f.call(action,{mint,preparationId:prepared.data.preparationId},cookie)).status,503);assert.equal(f.calls.length,before);assert.equal(f.keyOpens,0);assert.equal(f.sends,0);
});




test('recovery-only public preparation cannot execute an unexecuted original after native source revocation',async t=>{
 const f=await fixture(t),cookie=await f.login(),mint=f.request.sources[0].mint,prepared=await f.call('prepare',{mint},cookie);assert.equal(prepared.status,200,JSON.stringify(prepared.data));
 f.event.transaction.meta.err={InstructionError:[0,'SyntheticSourceRevoked']};
 const before=f.calls.length,result=await f.call('execute',{mint,preparationId:prepared.data.preparationId},cookie);assert.equal(result.status,503);assert.equal(result.data.originalOnly,true);assert.equal(result.data.financialAdmission,false);assert(!f.calls.slice(before).includes('/custody/execute'),'Recovery-only state cannot enter private financial execution.');assert.equal(f.keyOpens,0);assert.equal(f.sends,0);
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.original,undefined);assert.equal(row.signerInvocations?.length||0,0);assert.equal(row.transport,undefined);
});
