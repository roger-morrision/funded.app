// Fresh primary AND app Node processes, actual retained PG/RO FILE ownership.
// Persisted SDK-codec RPC remains synthetic, not validator/live acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPromotionLaunchNativeFixture} from '../helpers/custody-promotion-launch-native-fixture.mjs';
import {writePromotionRestartBank,openPromotionRestartRPC,promotionRestartResumeInput} from '../helpers/custody-promotion-restart-bank.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {devnetGenerationDigest as hash} from '../../server/devnet-generation-policy.mjs';
const sha=value=>createHash('sha256').update(value).digest('hex');
const statement=(input,wallet)=>`${input.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${input.statement}\n\nURI: ${input.uri}\nVersion: ${input.version}\nChain ID: ${input.chainId}\nNonce: ${input.nonce}\nIssued At: ${input.issuedAt}\nExpiration Time: ${input.expirationTime}`;

function childController(owned,role,payload){
 const child=fork(fileURLToPath(new URL('../helpers/custody-promotion-restart-child.mjs',import.meta.url)),[role],
  {env:{PATH:process.env.PATH,DEVNET_GENERATION_TEST_DB_GO:'disposable-network-none-unix'},stdio:['ignore','ignore','pipe','ipc']});
 const events=[],waiters=new Set();let exited=false,code,signal,stderr='',spawnError;
 const closed=new Promise(resolve=>child.once('close',(c,s)=>{exited=true;code=c;signal=s;for(const notify of waiters)notify();resolve();}));
 child.once('error',error=>{spawnError=error;for(const notify of waiters)notify();});
 child.stderr.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-4000);});
 child.on('message',message=>{assert.equal(message.pid,child.pid);events.push(message);for(const notify of waiters)notify();});
 const wait=event=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>finish(Error('Owned promotion restart child exceeded its 60-second action bound.')),60000);
  const inspect=()=>{const failure=events.find(value=>value.event==='failure'),found=events.find(value=>value.event===event);
   if(spawnError)finish(spawnError);else if(failure)finish(Error(failure.error));else if(found)finish(null,found);else if(exited)finish(Error('Owned promotion restart child exited before '+event+'. '+stderr));};
  function finish(error,value){clearTimeout(timer);waiters.delete(inspect);error?reject(error):resolve(value);}waiters.add(inspect);inspect();
 });
 const stop=async()=>{
  if(exited)return;
  if(child.connected)child.send({op:'stop'});else child.kill('SIGTERM');
  let timer;try{await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(()=>{child.kill('SIGTERM');resolve();},5000);})]);}finally{clearTimeout(timer);}
  if(!exited){let killTimer;try{await Promise.race([closed,new Promise(resolve=>{killTimer=setTimeout(()=>{child.kill('SIGKILL');resolve();},5000);})]);}finally{clearTimeout(killTimer);}await closed;}
 };
 const control={child,events,wait,stop,async done(){let timer;try{await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Owned restart child did not exit after draining.')),10000);})]);}finally{clearTimeout(timer);}assert.equal(code,0,stderr);assert.equal(signal,null);assert.equal(stderr,'');}};owned.add(control);
 child.send({op:'start',role,...payload});return control;
}

test('actual new primary and public client processes publish the retained paid original using only two resume IDs and a genuine SIWS cookie',async t=>{
 const directory=await mkdtemp('/tmp/w4-promotion-process-'),bankPath=join(directory,'public-bank.json'),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token'),children=new Set();
 let service,privateServer,rpc,firstIdentity;const closePrivate=async()=>{if(!privateServer?.listening)return;privateServer.closeAllConnections();await new Promise(resolve=>privateServer.close(resolve));};
 t.after(async()=>{for(const child of children)await child.stop();if(service){service.stop();await service.drain();}firstIdentity?.stop();await firstIdentity?.drain();await closePrivate();await rpc?.close();assert(directory.startsWith('/tmp/w4-promotion-process-'));await rm(directory,{recursive:true,force:true});});
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 rpc=await openPromotionRestartRPC(t,{snapshotPath:bankPath});privateServer=createServer((req,res)=>{if(service)void service.handle(req,res);else{res.writeHead(503);res.end();}});
 await new Promise(resolve=>privateServer.listen(0,'127.0.0.1',resolve));const port=privateServer.address().port,endpoint=`http://127.0.0.1:${port}/`,realFetch=globalThis.fetch;
 const f=await custodyPromotionLaunchNativeFixture(t,{residentRuntimeReferences:{SOLANA_RPC_URL:rpc.url},residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:tokenFile},
  selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:tokenFile},
  walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile}});
 const fixedPriceFetch=globalThis.fetch,loopback=new Set([new URL(endpoint).origin,new URL(rpc.url).origin]);
 t.mock.method(globalThis,'fetch',(url,options)=>{const value=typeof url==='string'?url:url instanceof URL?url.href:url.url;return loopback.has(new URL(value).origin)?realFetch(url,options):fixedPriceFetch(url,options);});
 service=await createCustodyResidentService({custodyResident:f.custodyOwner});
 firstIdentity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration});const auth=createReferralAuth(f.appStore,{walletReferralClient:firstIdentity,requireWalletReferralIdentity:true});
 const challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),wallet=String(f.generated.creator.publicKey),siws=Buffer.from(statement(challenge.input,wallet)),session=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',signedMessage:siws.toString('base64'),signature:bs58.encode(nacl.sign.detached(siws,f.generated.creator.secretKey))},origin,'devnet');
 assert(session?.token);const cookie=session.token;let resume,before;
 {
  const intake=f.newIntake(),mint=f.generated.record.mint,metadata=await intake.request('metadata',f.generated.request);await f.store.writeMetadata({...f.generated.record,metadataOrigin:'https://funded.vip'},null,null);
  assert.equal((await intake.request('metadata-lease',{mint,preparationId:metadata.preparationId})).retired,false);
  const quotes=await intake.request('quote',{mint,tier:'pro'}),built=await intake.request('construct',{mint,serviceQuoteId:quotes.serviceQuote.id,promotionQuoteId:quotes.promotionQuote.id,input:f.input,
   reviewedCost:{buyMaximum:String(BigInt(f.solAmount)+(BigInt(f.solAmount)+99n)/100n),promotionBurnBaseUnits:quotes.nativeQuote.burnBaseUnits,serviceLamports:quotes.serviceQuote.amountLamports}});
  const tx=VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64,'base64'));tx.sign([f.generated.creator,f.generated.mint]);const wire=Buffer.from(tx.serialize()).toString('base64'),signature=bs58.encode(tx.signatures[0]),registration=structuredClone(built.registration);
  registration.signature=registration.pumpFeeRoute.transaction=signature;const policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(launchPolicyStatement(registration)),f.generated.creator.secretKey));
  await intake.request('archive',{mint,preparationId:built.preparationId,walletTransactionBase64:wire});const consent=await intake.request('consent',{mint,preparationId:built.preparationId,policySignature});
  assert.equal((await intake.request('submit',{mint,preparationId:built.preparationId})).status,'uncertain');assert.equal((await intake.request('recover',{mint,preparationId:built.preparationId})).status,'finalized');
  await intake.request('setup',{mint,preparationId:built.preparationId});
  const prepared=await f.preparations.prepare({kind:'reward-vault',inputs:{mint}}),reserved=await f.journal.reserve(await f.preparations.resolveForReservation({preparationId:prepared.preparationId})),execution=await f.newExecution();
  await execution.execute({schemaVersion:1,reservationId:reserved.row.reservationId});
  const saved=await f.journal.readOriginal({genesisHash:f.policy.generation.genesisHash,authority:f.policy.generation.deployment.authority,reservationId:reserved.row.reservationId});assert(saved.original&&saved.transport.status==='uncertain'&&!saved.terminal);
  resume=promotionRestartResumeInput({mint,preparationId:built.preparationId});
  before={consentId:consent.consentId,creatorSignature:signature,vaultSignature:saved.original.signature,wireHash:saved.original.wireHash,messageHash:saved.messageHash,
   originalHash:hash(saved.original),consentHash:hash((await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[consent.consentId])).rows[0].payload),
   vaultPreparationId:prepared.preparationId,reservationId:saved.reservationId,quoteHash:hash(saved.quote),promotionReceiptHash:saved.quote.nativeSource.setup.promotionReceiptHash,
   quoteRowsHash:hash(await f.rows()),httpRequests:f.http.requests.length};
  intake.stop();await intake.drain();execution.stop();await execution.drain();
 }
 // Caller transaction data, quote objects and detached consent above are not
 // in this resume object or any child message. Only genuine auth cookie stays.
 assert.deepEqual(Object.keys(resume).sort(),['mint','preparationId']);assert.deepEqual(f.counts,{creatorSend:1,vaultSend:1,keyOpen:1});
 const bank=await writePromotionRestartBank(bankPath,{genesisHash:f.policy.generation.genesisHash,baseline:f.policy.generation.baseline,slot:f.clock.slot+1,blockTime:f.bank.blockTime+2,accounts:f.accounts,transactions:f.transactions});
 assert(!(await readFile(bankPath,'utf8')).includes('policySignature'));assert(!(await readFile(bankPath,'utf8')).includes(cookie));
 service.stop();await service.drain();service=null;firstIdentity.stop();await firstIdentity.drain();await closePrivate();
 for(const owner of [f.preparations,f.journal,f.producer]){owner.stop();await owner.drain();}await f.writerStore.close();await f.appStore.close();
 const primary=childController(children,'primary',{env:f.residentEnv,rpcUrl:rpc.url,port}),ready=await primary.wait('ready');assert.notEqual(ready.pid,process.pid);assert.equal(ready.databaseServerIdentitySha256,f.policy.generation.storage.databaseServerIdentitySha256);
 const message={env:f.appEnv,rewardPath:f.residentEnv.AUTOMATIC_REWARD_STORE_PATH,rpcUrl:rpc.url,cookie,input:resume,expectedStatus:200};assert(!JSON.stringify(message).includes('policySignature'));
 const app=childController(children,'app',message),result=await app.wait('result');await app.done();assert.notEqual(result.pid,primary.child.pid);
 assert.equal(result.signature,before.vaultSignature);assert.equal(result.messageHash,before.messageHash);assert.equal(result.vaultPreparationId,before.vaultPreparationId);assert.equal(result.promotionReceiptHash,before.promotionReceiptHash);
 assert.deepEqual(result.requestFields.sort(),['mint','preparationId']);assert.deepEqual(result.counters,{keyOpen:0,forbiddenHTTP:0,price:0});
 const row=(await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[before.reservationId])).rows[0].payload;
 assert.equal(row.original.signature,before.vaultSignature);assert.equal(row.original.wireHash,before.wireHash);assert.equal(hash(row.original),before.originalHash);assert.equal(hash(row.quote),before.quoteHash);assert.equal(row.terminal.outcome,'succeeded');
 assert.equal(hash(await f.rows()),before.quoteRowsHash);assert.equal(f.http.requests.length,before.httpRequests);assert.equal(sha(await readFile(bankPath)),bank.sha256);
 const source=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='devnetGenerationSources' AND entity_key=$1",['protected-v3-launch:'+resume.mint])).rows[0].payload;assert.equal(source.sourceHash,result.sourceHash);
 const retainedConsent=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[before.consentId])).rows[0].payload;assert.equal(retainedConsent.signature,before.creatorSignature);assert.equal(hash(retainedConsent),before.consentHash);
 // Expire only this genuine signed-in session for a refusal-only check; never
 // fabricate or restore an auth session/identity to make recovery succeed.
 assert.equal((await f.control.query("UPDATE public.auth_records SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE kind='referral-session' AND token_hash=$1",[sha(cookie)])).rowCount,1);
 const expired=childController(children,'app',{...message,expectedStatus:401}),refused=await expired.wait('result');await expired.done();assert.equal(refused.status,401);assert.notEqual(refused.pid,result.pid);assert.deepEqual(refused.counters,{keyOpen:0,forbiddenHTTP:0,price:0});
 await primary.stop();await primary.done();const stopped=primary.events.find(event=>event.event==='stopped');assert.deepEqual(stopped.counters,{keyOpen:0,forbiddenHTTP:0,price:0});
 assert.deepEqual(f.counts,{creatorSend:1,vaultSend:1,keyOpen:1});rpc.assert();
});
