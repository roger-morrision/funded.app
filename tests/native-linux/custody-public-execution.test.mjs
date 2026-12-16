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
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {custodyLaunchBootstrapFixture} from '../helpers/custody-launch-bootstrap-fixture.mjs';
import {addStandardAgencyEvent} from '../helpers/custody-launch-agency-event.mjs';
import {createHash} from 'node:crypto';
import {createTokenMetadataRoutes} from '../../server/routes/devnet-metadata.mjs';
import {createPageDelivery} from '../../server/page-delivery.mjs';
import {metadataStatement,devnetLaunchMetadataUri,DEVNET_METADATA_ORIGIN} from '../../devnet-metadata.js';
import {metadataStatementHash} from '../../atomic-launch-authorization.js';
import {createGenerationMintIntent} from '../../src/features/shared/devnet-generation-intent.js';
import {postStandardLaunch} from '../../server/custody-launch-client.mjs';
import {reserveLaunchSymbol} from '../../server/launch-protections.mjs';
import {launchPreparationRequest} from '../helpers/devnet-generation-launch-event.mjs';
import {buildCustodyStandardTransaction} from '../../src/features/launch/custody-standard-build.js';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {createV3LaunchConfig} from '../../server/v3-launch-config.mjs';
import {custodySourcePhysicalFixture,mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {readJsonBody} from '../../server/request-body.mjs';
import {WALLET_IDENTITY_ORIGIN as origin} from '../../server/wallet-referral-http-data.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {finishRewardVaultSetup} from '../../src/features/launch/reward-vault-handoff.js';
import {handoffDiagnostics} from '../helpers/w9-handoff-diagnostics.mjs';

const pair=seed=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed));
const message=(i,wallet)=>`${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;
async function fixture(t,{agency=false,unreserved=false,diagnostics,dropRecoveryResponse=false}={}){
 const directory=await mkdtemp(join(tmpdir(),'custody-public-execution-')),tokenFile=join(directory,'custody-token'),identityFile=join(directory,'identity-token');
 await writeFile(tokenFile,'c'.repeat(48),{mode:0o400});await writeFile(identityFile,'i'.repeat(48),{mode:0o400});
 let service,droppedResponse;const calls=[],privateOperations=new Set(),privateServer=createServer((req,res)=>{
  calls.push(req.url);const end=diagnostics?.begin('private-http',{path:req.url});
  res.once('finish',()=>end?.({status:res.statusCode}));
  res.once('close',()=>{if(!res.writableFinished)end?.({closedBeforeFinish:true});});
  if(dropRecoveryResponse&&!droppedResponse&&req.url==='/custody/recover')res.end=()=>{
   // Drop one successful recovery receipt only after actual bank acceptance.
   droppedResponse={bankAccepted:sends===1,keyOpens:f.keyOpens,status:res.statusCode,connectionOpen:!res.destroyed&&!res.writableFinished};
   diagnostics?.record('private-recovery-response-dropped',droppedResponse);res.destroy();return res;
  };
  if(service){
   const operation=service.handle(req,res);privateOperations.add(operation);
   void operation.then(()=>privateOperations.delete(operation),()=>privateOperations.delete(operation));
  }else{res.writeHead(503);res.end();}
 });
 await new Promise(resolve=>privateServer.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${privateServer.address().port}/`;
 t.after(async()=>{if(service){service.stop();await service.drain();}await new Promise(resolve=>privateServer.close(resolve));await rm(directory,{recursive:true,force:true});});
 const f=await (agency?custodyLaunchBootstrapFixture:unreserved?custodyLaunchSetupFixture:custodySourcePhysicalFixture)(t,{...(agency||unreserved?{...(agency?{agency:true}:{}),residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:(await mountLaunchFixtureAuthority(t)).keyFile}}:{}),walletIdentityReferences:{FUNDED_WALLET_IDENTITY_URL:endpoint,FUNDED_WALLET_IDENTITY_TOKEN_FILE:identityFile},residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:tokenFile},selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:endpoint,FUNDED_SIGNER_TOKEN_FILE:tokenFile}});
 assert.equal(f.appEnv.FUNDED_SIGNER_URL,endpoint,'Physical fixture must pin selected app references before generation configuration hashing.');
 service=await createCustodyResidentService({custodyResident:f.custodyOwner});
 if(!agency)f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:f.request.adapter.input.blockhash,lastValidBlockHeight:f.request.adapter.input.lastValidBlockHeight}});
 let sends=0,bankWire;
 f.connection.sendRawTransaction=async(bytes,options)=>{assert.deepEqual(options,{skipPreflight:false,maxRetries:0,preflightCommitment:'finalized'});sends++;assert.equal(sends,1,'Only one physical QA bank transport is permitted.');bankWire=Buffer.from(bytes).toString('base64');assert.equal(decodeCustodyWire(bankWire).messageHash,f.saved.row.messageHash,'Transport must use the exact initially reserved original.');const row=await f.journal.readOriginal(f.scope);assert.equal(row.original.transactionBase64,bankWire,'Exact signed bytes must be durable before transport.');assert.equal(row.transport.status,'reserved');assert.equal(decodeCustodyWire(bankWire).signatures.length,1);const result=f.landVault(bankWire);diagnostics?.record('synthetic-bank-accepted',{sends});return result.signature;};
 if(agency){
  f.connection.getSignatureStatuses=async()=>({context:{slot:f.clock.slot+1},value:[null]});
  f.connection.sendRawTransaction=async bytes=>{assert.equal(++sends,1);bankWire=Buffer.from(bytes).toString('base64');assert.equal(bankWire,f.request.transactionBase64);return f.request.registration.signature;};
 }
 const identity=createWalletReferralClient({store:f.appStore,generation:f.appGeneration}),auth=createReferralAuth(f.appStore,{walletReferralClient:identity,requireWalletReferralIdentity:true}),routes=[];
 const makeRoute=()=>{const route=createAppCustodyRuntime({store:f.appStore,generation:f.appGeneration,walletReferralClient:identity,referralAuth:auth,body:req=>readJsonBody(req,{maxBytes:8192,timeoutMs:2000}),respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});for(const action of ['prepare','execute','recover'])assert.equal(route.publicPost('/api/custody/reward-vault/'+action),true);assert.equal(route.publicPost('/api/custody/reward-vault/unknown'),false);routes.push(route);return route;};
 let route=makeRoute();const publicServer=createServer((req,res)=>{void route.handle(req,res,new URL(req.url,origin)).then(handled=>{if(!handled){res.writeHead(404);res.end();}});});await new Promise(resolve=>publicServer.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>publicServer.close(resolve));for(const r of routes)r.stop();identity.stop();await Promise.all([...routes.map(r=>r.drain()),identity.drain()]);});
 async function login(seed=31){const k=pair(seed),wallet=bs58.encode(k.publicKey),challenge=await auth.prepareCombined('siws',origin,'devnet',{referralCode:null,referralSource:null}),bytes=Buffer.from(message(challenge.input,wallet));const result=await auth.verifyCombined({challengeId:challenge.challengeId,kind:'siws',wallet,signatureType:'ed25519',signedMessage:bytes.toString('base64'),signature:bs58.encode(nacl.sign.detached(bytes,k.secretKey))},origin,'devnet');assert(result?.token);return result.token;}
 async function call(action,input,cookie=''){
  const end=diagnostics?.begin('public-http',{action});
  try{
   const response=await fetch(`http://127.0.0.1:${publicServer.address().port}/api/custody/${agency?'standard-launch':'reward-vault'}/`+action,{method:'POST',headers:{origin,'content-type':'application/json',cookie:cookie?'funded_referral_session='+cookie:''},body:JSON.stringify(input)});
   assert.equal(response.headers.get('cache-control'),'no-store');const data=await response.json();
   end?.({status:response.status,code:data.code??null,state:data.status??null,terminal:data.terminalOutcome??null});
   return{status:response.status,data};
  }catch(error){end?.({errorName:error.name,errorCode:error.code??null});throw error;}
 }
 async function drainPrivate(){
  let timer;const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Existing private fixture operation did not complete within 120 seconds.')),120000);});
  try{await Promise.race([Promise.all([...privateOperations]),deadline]);}
  finally{clearTimeout(timer);}
 }
 return{...f,calls,login,call,drainPrivate,rehydrate:()=>{route=makeRoute();},get droppedResponse(){return droppedResponse;},get sends(){return sends;},get bankWire(){return bankWire;},get keyOpens(){return f.keyOpens;}};
}
test('Standard launch inspection recovers a lost prepare response and cancels only an absent private original',async t=>{
 const f=await fixture(t,{agency:true}),cookie=await f.login(),other=await f.login(32),mint=f.registration.mint;
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction;
 for(const signature of tx.signatures)signature.fill(0);
 const input={...f.request,transactionBase64:Buffer.from(tx.serialize()).toString('base64'),registration:structuredClone(f.registration)};
 const inspect=()=>f.call('inspect',{mint},cookie);
 assert.equal((await f.call('inspect',{mint},other)).status,403);
 assert.equal((await f.call('inspect',{mint})).status,401);
 assert.notEqual((await f.call('inspect',{mint,creator:f.registration.creatorWallet},cookie)).status,200);
 assert.equal((await inspect()).data.status,'unprepared');
 const prepared=await f.call('prepare',input,cookie);assert.equal(prepared.status,200);
 f.rehydrate();
 const recovered=(await inspect()).data;
 assert.deepEqual(recovered,{mint,creator:input.registration.creatorWallet,metadataPreparationId:input.preparationId,
  preparationId:prepared.data.preparationId,messageHash:prepared.data.messageHash,signature:null,status:'prepared',
  lastValidBlockHeight:input.lastValidBlockHeight,registration:input.registration,serviceQuoteId:input.serviceQuoteId,
  transactionBase64:input.transactionBase64,originalOnly:true,financialAdmission:false});
 assert.notEqual((await f.call('cancel-unprepared',{mint},cookie)).status,200);
 const next=await launchPreparationRequest(f,{mintSeed:47,symbol:'LST'}),another={mint:next.record.mint};
 assert.deepEqual((await f.call('inspect',another,cookie)).data,{...another,status:'metadata-unavailable',originalOnly:true,financialAdmission:false});
 assert.equal((await f.call('cancel-unprepared',another,cookie)).status,403);
 const metadata=await f.generation.prepareLaunch(next.request);
 await f.store.writeMetadata({...next.record,metadataOrigin:DEVNET_METADATA_ORIGIN},null,null);
 await reserveLaunchSymbol({store:f.store,record:next.record,mintExists:async()=>false});
 const cancel=()=>f.call('cancel-unprepared',another,cookie);
 assert.equal((await f.call('cancel-unprepared',another,other)).status,403);
 f.accounts.set(another.mint,{lamports:1});assert.notEqual((await cancel()).status,200);
 f.accounts.delete(another.mint);
 const lease=(await f.store.read()).launchSymbolReservations.LST;
 const config=await createV3LaunchConfig({solanaCluster:'devnet',store:f.appStore,generationAdmission:f.appGeneration,env:f.appEnv})(),quote=(await f.call('quote',another,cookie)).data;
 const built=await buildCustodyStandardTransaction({connection:f.connection,session:{address:next.record.creatorWallet},mint:next.mint,
  input:{supply:1000000000,decimals:6,communityAllocation:3,name:next.record.name,symbol:next.record.symbol,feeShares:f.registration.feeDistribution.creatorDirected.shares},
  config,metadata:{uri:devnetLaunchMetadataUri(another.mint)},quote,reviewedCost:{buyMaximum:'10000000000'}});
 const preparing={...another,preparationId:metadata.preparationId,serviceQuoteId:quote.id,lastValidBlockHeight:built.lastValidBlockHeight,registration:built.registration,transactionBase64:Buffer.from(built.transaction.serialize()).toString('base64')};
 const simulate=f.connection.simulateTransaction;let cancelled;
 f.connection.simulateTransaction=async(...args)=>{
  const result=await simulate(...args);cancelled=await cancel();return result;
 };
 const losingPrepare=await f.call('prepare',preparing,cookie);
 f.connection.simulateTransaction=simulate;
 assert.equal(cancelled?.data.status,'cancelled-unprepared');assert.equal(losingPrepare.status,503);
 assert.equal((await f.store.read()).launchSymbolReservations.LST,undefined);
 await f.store.update(state=>{state.launchSymbolReservations.LST={...lease,reservedAt:lease.reservedAt+1};});
 assert.equal((await cancel()).data.status,'cancelled-unprepared');
 assert.equal((await f.store.read()).launchSymbolReservations.LST.reservedAt,lease.reservedAt+1);
 assert.equal((await f.call('inspect',another,cookie)).data.status,'cancelled-unprepared');
 const reserve=()=>postStandardLaunch({generation:f.appGeneration,store:f.appStore,action:'metadata-lease',input:{mint,preparationId:input.preparationId}});
 const priorLease=(await f.store.read()).launchSymbolReservations[f.input.record.symbol];
 assert.equal((await reserve()).retired,false);
 assert.deepEqual((await f.store.read()).launchSymbolReservations[f.input.record.symbol],priorLease,'prior captured lease stays byte-identical');
 await f.store.update(state=>{const lease=state.launchSymbolReservations[f.input.record.symbol];lease.expiresAt=lease.holdUntil=Date.now()-1;});
 assert.equal((await reserve()).retired,false);
 assert.equal((await f.store.read()).launchSymbolReservations[f.input.record.symbol].metadataPreparationId,input.preparationId);
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});
 f.connection.getBlockHeight=async()=>input.lastValidBlockHeight+1;
 const expired=(await inspect()).data;assert.equal(expired.status,'expired-unsigned');assert.equal(expired.preparationId,recovered.preparationId);
 assert.equal((await reserve()).retired,true);
 assert.equal((await f.store.read()).launchSymbolReservations[f.input.record.symbol],undefined);assert.equal(f.sends,0);
});
test('Cancelled Standard metadata publication cannot reclaim its ticker after delayed publication or replay',async t=>{
 const f=await fixture(t,{agency:true}),cookie=await f.login(),config={generationAdmission:f.appGeneration.publicDescriptor()};
 let resume,started,published=0;
 const paused=new Promise(resolve=>{resume=resolve;}),publishing=new Promise(resolve=>{started=resolve;});
 const next=await launchPreparationRequest(f,{mintSeed:48,symbol:'RACE'});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const record={...next.record,imageSha256:createHash('sha256').update(png).digest('hex')};
 const intent=await createGenerationMintIntent({descriptor:config.generationAdmission,mint:record.mint,creator:record.creatorWallet,kind:'protected-v3-launch',metadataStatementHash:await metadataStatementHash(record),signGenerationIntent:bytes=>nacl.sign.detached(bytes,next.mint.secretKey)});
 const signed={...record,generationMintIntent:intent,imageType:'image/png',imageBase64:png.toString('base64'),signature:bs58.encode(nacl.sign.detached(Buffer.from(metadataStatement(record)),next.creator.secretKey))};
 let reply;
 const respond=(_,status,data)=>{reply={status,data};};
 const metadata=createTokenMetadataRoutes({generation:f.appGeneration,store:f.appStore,solanaCluster:'devnet',solanaRpcUrl:'unused',devnetMetadataOrigin:origin,body:async()=>signed,respond,connectionFactory:()=>f.connection,
  publish:async({record})=>{
   published++;started();await paused;return record;
  },verifyPublication:async saved=>({uri:devnetLaunchMetadataUri(saved.mint,origin)})});
 const send=async()=>{reply=null;await metadata({method:'POST'},{},new URL('/api/token-metadata',origin));return reply;};
 const lease=async()=>(await f.store.read()).launchSymbolReservations.RACE;
 const delayed=send();await Promise.race([publishing,delayed.then(()=>assert.fail('Publication did not reach the pause'))]);
 try{
  assert.equal(await lease(),undefined);
  assert.equal((await f.call('cancel-unprepared',{mint:record.mint},cookie)).data.status,'cancelled-unprepared');
 }finally{resume();}
 assert.equal((await delayed).status,409);assert.equal(await lease(),undefined);
 assert.equal((await send()).status,409);assert.equal(await lease(),undefined);assert.equal(published,1);
 const newer=await launchPreparationRequest(f,{mintSeed:49,symbol:'RACE'});
 await reserveLaunchSymbol({store:f.store,record:newer.record,mintExists:async()=>false});
 const saved=await lease();assert.equal(saved.mint,newer.record.mint);
 assert.equal((await send()).status,409);assert.deepEqual(await lease(),saved);
 assert.equal(f.sends,0);
});
test('Authenticated Standard launch HTTP binds creator, private quote, wallet archive, one send and original setup',async t=>{
 const f=await fixture(t,{agency:true}),cookie=await f.login(),other=await f.login(32),mint=f.registration.mint;
 const config=await createV3LaunchConfig({solanaCluster:'devnet',store:f.appStore,generationAdmission:f.appGeneration,env:f.appEnv})();
 assert.equal(config.ready,true);assert.equal(config.protocolSplit.agencyPercent,10);assert.equal(config.serviceFees.hash,f.quote.policyHash);
 const next=await launchPreparationRequest(f,{mintSeed:46,symbol:'IMG'});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const record={...next.record,imageSha256:createHash('sha256').update(png).digest('hex')};
 const intent=await createGenerationMintIntent({descriptor:config.generationAdmission,mint:record.mint,creator:record.creatorWallet,kind:'protected-v3-launch',metadataStatementHash:await metadataStatementHash(record),signGenerationIntent:bytes=>nacl.sign.detached(bytes,next.mint.secretKey)});
 const signed={...record,generationMintIntent:intent,imageType:'image/png',imageBase64:png.toString('base64'),signature:bs58.encode(nacl.sign.detached(Buffer.from(metadataStatement(record)),next.creator.secretKey))};
 let reply;
 const respond=(_,status,data)=>{reply={status,data};};
 const metadata=createTokenMetadataRoutes({generation:f.appGeneration,store:f.appStore,solanaCluster:'devnet',solanaRpcUrl:'unused',devnetMetadataOrigin:origin,body:async()=>signed,respond,connectionFactory:()=>f.connection,
  publish:async({record})=>record,verifyPublication:async saved=>({uri:devnetLaunchMetadataUri(saved.mint,origin)})});
 await metadata({method:'POST'},{},new URL('/api/token-metadata',origin));assert.equal(reply.status,201);assert.equal(reply.data.preparationId,(await f.store.read()).devnetGenerationLaunchPreparations[record.mint].id);
 const pages=createPageDelivery({store:f.appStore,solanaCluster:'devnet',respond});
 await pages.handlePublicMetadata({method:'GET'},{},new URL('/m/'+record.mint,origin));
 assert.equal(reply.status,200);assert.equal(reply.data.image,origin+'/devnet-images/'+record.mint);assert.equal(reply.data.creatorWallet,undefined);
 let image;await pages.handlePublicMetadata({method:'GET'},{writeHead:status=>assert.equal(status,200),end:content=>{image=content;}},new URL(reply.data.image));
 assert.deepEqual(image,png);
 assert.equal((await f.call('quote',{mint},other)).status,403);
 const quote=await f.call('quote',{mint},cookie);assert.equal(quote.status,200);assert.equal(quote.data.payer,f.registration.creatorWallet);
 assert(!Object.hasOwn(quote.data,'binding'));
 const built=await buildCustodyStandardTransaction({connection:f.connection,session:{address:f.registration.creatorWallet},mint:f.input.mint,
  input:{supply:1000000000,decimals:6,communityAllocation:3,name:f.input.record.name,symbol:f.input.record.symbol,feeShares:f.registration.feeDistribution.creatorDirected.shares},
  config,metadata:{uri:f.registration.metadataUri},quote:quote.data,reviewedCost:{buyMaximum:'10000000000'}});
 const tx=built.transaction;
 const input={mint,preparationId:f.prepared.preparationId,serviceQuoteId:quote.data.id,lastValidBlockHeight:built.lastValidBlockHeight,registration:built.registration,transactionBase64:Buffer.from(tx.serialize()).toString('base64')};
 tx.sign([f.input.creator,f.input.mint]);
 const approved=structuredClone(input.registration);
 approved.signature=approved.pumpFeeRoute.transaction=bs58.encode(tx.signatures[0]);
 approved.policyStatement=launchPolicyStatement(approved);
 approved.policySignature=bs58.encode(nacl.sign.detached(Buffer.from(approved.policyStatement),f.input.creator.secretKey));
 Object.assign(f.quote,quote.data);Object.assign(f.registration,built.registration);
 Object.assign(f.request,input,{registration:approved,transactionBase64:Buffer.from(tx.serialize()).toString('base64')});
 const prepared=await f.call('prepare',input,cookie);assert.equal(prepared.status,200);assert.equal(prepared.data.unsignedTransactionBase64,input.transactionBase64);
 const scope={mint,preparationId:prepared.data.preparationId};
 assert.equal((await f.call('archive',{...scope,walletTransactionBase64:input.transactionBase64},other)).status,503);
 assert.equal((await f.call('archive',{...scope,walletTransactionBase64:f.request.transactionBase64})).data.status,'wallet-archived');
 assert.equal((await f.call('submit',scope,other)).status,403);assert.equal(f.sends,0);
 assert.equal((await f.call('submit',scope,cookie)).data.status,'submitted');assert.equal(f.sends,1);
 f.rehydrate();await addStandardAgencyEvent(f);
 const final=await f.call('recover',scope,cookie);assert.equal(final.data.status,'finalized');assert.equal(final.data.signature,f.request.registration.signature);
 const completed=await f.call('setup',{...scope,policySignature:f.request.registration.policySignature},cookie);
 assert.equal(completed.data.stage,'native-created-setup-pending');assert.equal(f.sends,1);assert(!JSON.stringify(completed.data).includes(f.request.transactionBase64));
});
const noPrivateBytes=value=>{assert.equal(value.financialAdmission,false);assert(!/transactionBase64|unsignedTransactionBase64|messageBase64|walletContributions|signerInvocations|secretKey/.test(JSON.stringify(value)));};
test('launch browser handoff uses authenticated private setup and recovers the same terminal after app restart',async t=>{
 const diagnostics=handoffDiagnostics(t),f=await diagnostics.run('fixture',()=>fixture(t,{diagnostics})),cookie=await diagnostics.run('siws-login',()=>f.login()),mint=f.request.sources[0].mint,creatorWallet=bs58.encode(pair(31).publicKey);
 const policy={chain:'solana',cluster:'devnet',mint,creatorWallet,signature:bs58.encode(new Uint8Array(64).fill(8)),
  pumpFeeRoute:{initialAuthority:f.request.authority},rewardVaultSetup:f.appGeneration.publicDescriptor()};
 const key='funded.launch.'+mint,draft=new Map([[key,JSON.stringify(policy)]]),calls=[];let onlyRecover=false;
 const storage={getItem:k=>draft.get(k),setItem:(k,v)=>draft.set(k,v)};
 const app={assertWalletSessionCurrent:session=>assert.equal(session.address,creatorWallet),async apiRequest(path,{body}){
  const action=path.split('/').at(-1);if(onlyRecover)assert.equal(action,'recover','Restart may only recover the saved original.');
  calls.push(action);const response=await f.call(action,body,cookie);
  if(action==='execute'&&response.status===503){
   assert.deepEqual(response.data,{error:'The exact private preparation or original requires recovery.',originalOnly:true,financialAdmission:false});
   throw Object.assign(Error('The original private execute is pending.'),{code:'W9_PRIVATE_EXECUTE_PENDING'});
  }
  assert.equal(response.status,200,JSON.stringify(response.data));return {available:true,data:response.data};
 }};
 const run=()=>finishRewardVaultSetup(app,{session:{address:creatorWallet},storage,policy:JSON.parse(draft.get(key)),onStatus(){}});
 try{await diagnostics.run('browser-first-handoff',run);}
 catch(error){
  if(error.code!=='W9_PRIVATE_EXECUTE_PENDING')throw error;
  const original=draft.get(key),saved=JSON.parse(original).rewardVaultSetup;
  assert.match(saved.preparationId,/^[a-f0-9]{64}$/);assert.match(saved.messageHash,/^[a-f0-9]{64}$/);
  diagnostics.record('browser-failure-retained',{preparationId:saved.preparationId,messageHash:saved.messageHash,sends:f.sends,keyOpens:f.keyOpens});
  // A request deadline does not cancel an already-active custody owner. Wait
  // for that operation, then recover once without preparing or executing again.
  await f.drainPrivate();assert.equal(f.sends,1);assert.equal(f.keyOpens,1);onlyRecover=true;f.rehydrate();
  await diagnostics.run('browser-failure-recovery',run);
  assert.equal(draft.get(key),original,'Recovery must retain the exact saved preparation.');
  assert.equal(f.sends,1);assert.equal(f.keyOpens,1);
  diagnostics.record('browser-failure-recovered',{samePreparation:true,sends:f.sends,keyOpens:f.keyOpens});
 }
 assert.deepEqual(calls,['prepare','execute','recover']);assert.equal(f.sends,1);assert.equal(f.keyOpens,1);
 onlyRecover=true;f.rehydrate();await diagnostics.run('browser-restart-recovery',run);assert.deepEqual(calls,['prepare','execute','recover','recover']);assert.equal(f.sends,1);assert.equal(f.keyOpens,1);
 assert.equal(f.calls.filter(path=>path==='/custody/execute').length,1);
});
test('launch browser handoff retains its accepted original when the private recovery receipt is lost and restart only recovers',async t=>{
 const diagnostics=handoffDiagnostics(t),f=await fixture(t,{diagnostics,dropRecoveryResponse:true}),cookie=await f.login();
 const mint=f.request.sources[0].mint,creatorWallet=bs58.encode(pair(31).publicKey),key='funded.launch.'+mint;
 const policy={chain:'solana',cluster:'devnet',mint,creatorWallet,signature:bs58.encode(new Uint8Array(64).fill(8)),
  pumpFeeRoute:{initialAuthority:f.request.authority},rewardVaultSetup:f.appGeneration.publicDescriptor()};
 const draft=new Map([[key,JSON.stringify(policy)]]),calls=[],storage={getItem:k=>draft.get(k),setItem:(k,v)=>draft.set(k,v)};let onlyRecover=false;
 const app={assertWalletSessionCurrent:session=>assert.equal(session.address,creatorWallet),async apiRequest(path,{body}){
  const action=path.split('/').at(-1);if(onlyRecover)assert.equal(action,'recover','Lost-response recovery cannot request another execution.');
  calls.push(action);const response=await f.call(action,body,cookie);
  if(response.status!==200){
   assert.equal(response.status,503);
   assert.deepEqual(response.data,{error:'The exact private preparation or original requires recovery.',originalOnly:true,financialAdmission:false});
   throw Object.assign(Error(response.data.error),{status:response.status,originalOnly:response.data.originalOnly,action});
  }
  return {available:true,data:response.data};
 }};
 const run=()=>finishRewardVaultSetup(app,{session:{address:creatorWallet},storage,policy:JSON.parse(draft.get(key)),onStatus(){}});
 let failure;
 await assert.rejects(diagnostics.run('browser-receipt-loss',run),error=>{
  failure=error;return error.status===503&&error.originalOnly===true&&['execute','recover'].includes(error.action);
 });
 const original=draft.get(key),saved=JSON.parse(original).rewardVaultSetup;
 assert.match(saved.preparationId,/^[a-f0-9]{64}$/);assert.match(saved.messageHash,/^[a-f0-9]{64}$/);
 await f.drainPrivate();assert.equal(f.sends,1);assert.equal(f.keyOpens,1);
 onlyRecover=true;
 if(failure.action==='execute'){
  assert.equal(f.droppedResponse,undefined,'An execute deadline is not receipt loss.');
  f.rehydrate();await assert.rejects(diagnostics.run('browser-receipt-loss-after-execute-deadline',run),
   error=>error.status===503&&error.originalOnly===true&&error.action==='recover');
 }
 assert.deepEqual(f.droppedResponse,{bankAccepted:true,keyOpens:1,status:200,connectionOpen:true},'An accepted 200 recovery receipt must be dropped on an open connection before receipt loss is qualified.');
 assert.equal(draft.get(key),original);
 assert.equal((await f.journal.readOriginal(f.scope)).original.transactionBase64,f.bankWire);
 assert(!original.includes(f.bankWire),'Browser recovery must not expose the private signed wire.');
 const before=await f.journal.readOriginal(f.scope),signature=before.original.signatures[0].signature;
 f.rehydrate();await diagnostics.run('browser-receipt-loss-recovery',run);
 assert.equal(draft.get(key),original);assert.deepEqual(calls,['prepare','execute','recover','recover']);
 f.rehydrate();await run();assert.deepEqual(calls,['prepare','execute','recover','recover','recover']);
 assert.equal(draft.get(key),original);assert.equal(f.sends,1);assert.equal(f.keyOpens,1);
 const retained=await f.journal.readOriginal(f.scope);assert.equal(retained.original.transactionBase64,f.bankWire);assert.equal(retained.terminal.outcome,'succeeded');
 assert.equal(retained.original.signatures[0].signature,signature);assert.equal(retained.messageHash,saved.messageHash);
 assert.equal(f.calls.filter(path=>path==='/custody/execute').length,1);
});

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




test('creator recovery advances only an expired never-reserved vault and replays its exact successor after reload',async t=>{
 const f=await fixture(t,{unreserved:true}),cookie=await f.login(),wrong=await f.login(32),mint=f.request.sources[0].mint;
 const prepared=await f.call('prepare',{mint},cookie);
 assert.equal(prepared.status,200);
 const old=prepared.data,input={mint,preparationId:old.preparationId};
 const at=value=>({context:{slot:f.clock.slot+1},value}),blockhash=bs58.encode(pair(91).publicKey);
 f.connection.getLatestBlockhashAndContext=async()=>at({blockhash,lastValidBlockHeight:2200});
 f.connection.getBlockHeight=async()=>2001;f.connection.isBlockhashValid=async hash=>at(hash===blockhash);
 assert.equal((await f.call('recover',input,wrong)).status,403);
 const result=await f.call('recover',input,cookie),proof=result.data;
 assert.equal(result.status,200,JSON.stringify(proof));
 assert.notEqual(proof.preparationId,old.preparationId);assert.notEqual(proof.messageHash,old.messageHash);
 const g=f.generation.publicDescriptor();
 assert.deepEqual(proof,{schemaVersion:1,status:'unsigned-successor',mint,generationId:g.generationId,generationIdentityDigest:g.generationIdentityDigest,
  previousPreparationId:old.preparationId,previousMessageHash:old.messageHash,preparationId:proof.preparationId,messageHash:proof.messageHash,intentHash:old.intentHash,financialAdmission:false});
 f.rehydrate();
 assert.deepEqual(await f.call('recover',input,cookie),result);
 assert.equal((await f.call('execute',input,cookie)).status,503);
 assert.equal((await f.call('recover',{mint,preparationId:'0'.repeat(64)},cookie)).status,503);
 assert.equal(f.sends,0);
});

test('recovery-only public preparation cannot execute an unexecuted original after native source revocation',async t=>{
 const f=await fixture(t),cookie=await f.login(),mint=f.request.sources[0].mint,prepared=await f.call('prepare',{mint},cookie);assert.equal(prepared.status,200,JSON.stringify(prepared.data));
 f.event.transaction.meta.err={InstructionError:[0,'SyntheticSourceRevoked']};
 const before=f.calls.length,result=await f.call('execute',{mint,preparationId:prepared.data.preparationId},cookie);assert.equal(result.status,503);assert.equal(result.data.originalOnly,true);assert.equal(result.data.financialAdmission,false);assert(!f.calls.slice(before).includes('/custody/execute'),'Recovery-only state cannot enter private financial execution.');assert.equal(f.keyOpens,0);assert.equal(f.sends,0);
 const row=await f.journal.readOriginal(f.scope);assert.equal(row.original,undefined);assert.equal(row.signerInvocations?.length||0,0);assert.equal(row.transport,undefined);
});
