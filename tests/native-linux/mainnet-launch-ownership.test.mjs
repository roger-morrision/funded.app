import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeLaunchDatabase} from '../helpers/mainnet-launch-native-fixture.mjs';
import {loadLaunch,digest,finalizedFixture} from '../security/mainnet-launch-standard-fixture.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {Keypair,VersionedTransaction} from '@solana/web3.js';

const {fixture,persistStore,faults}=nativeLaunchDatabase(test),oldStack=Error.prepareStackTrace;
test.before(()=>{Error.prepareStackTrace=(error,frames)=>error.name+': '+error.message+'\n'+frames.slice(0,5).map(frame=>' at '+frame.getFunctionName()+' '+(String(frame.getFileName()).startsWith('data:')?'fixture-module':frame.getFileName())+':'+frame.getLineNumber()).join('\n');});
test.after(()=>{Error.prepareStackTrace=oldStack;});

async function launchApp(t,f){
 const {createMainnetLaunchApplication}=await loadLaunch('server/routes/mainnet-launch.mjs',f.release);
 const env={...f.env,PUBLIC_APP_URL:'https://richpad.fun',DATABASE_URL:'postgres://localhost/funded_app',
  FUNDED_MAINNET_LAUNCH_DEPLOYMENT:JSON.stringify(f.deployment),FUNDED_MAINNET_LAUNCH_DATABASE_URL:f.databaseUrl};
 const options={cluster:'mainnet-beta',env,connectionFactory:()=>f.connection,now:()=>f.now};
 const app={session:{wallet:f.request.creator,createdAt:Date.now()-1,expiresAt:Date.now()+60000},reads:0};
 const runtime=app.runtime=createMainnetLaunchApplication({...options,referralSession:async()=>app.session,
  body:async req=>{app.reads++;return req.input;},respond:(res,status,data)=>Object.assign(res,{status,data})});
 t.after(()=>runtime.close());await runtime.start();
 app.post=async(action,input,origin=env.PUBLIC_APP_URL)=>{
  const res={};assert.equal(await runtime.handle({method:'POST',headers:{origin},input},res,new URL('/api/mainnet-launch/'+action,origin)),true);
  return res;
 };
 return app;
}

test('an isolated launch database with tables but no initialized singleton is refused',async t=>{
 const f=await fixture(t,{beforePrepare:true});
 const {rows:[meta]}=await f.control.query('DELETE FROM state_meta WHERE id=1 RETURNING version,last_indexed_at');
 try{
  const reopened=f.reopen();t.after(()=>reopened.close());
  await assert.rejects(reopened.read(),/initialized/i);
  assert.equal((await f.control.query('SELECT count(*) FROM state_meta')).rows[0].count,'0');
 }finally{await f.control.query('INSERT INTO state_meta(id,version,last_indexed_at) VALUES(1,$1,$2)',[meta.version,meta.last_indexed_at]);}
});

test('the app database cannot be reused for isolated launch startup',async t=>{
 const f=await fixture(t,{beforePrepare:true});
 const {createMainnetLaunchRuntime}=await loadLaunch('server/mainnet-launch-runtime.mjs',f.release);
 const env={...f.env,DATABASE_URL:f.databaseUrl,FUNDED_MAINNET_LAUNCH_DATABASE_URL:f.databaseUrl,
  FUNDED_MAINNET_LAUNCH_DEPLOYMENT:JSON.stringify(f.deployment)};
 const alias=createMainnetLaunchRuntime({cluster:'mainnet-beta',env});
 await assert.rejects(alias.start(),/isolated/i);await alias.close();
});

test('restored unsigned rows cannot claim finality or a signature',async t=>{
 const f=await fixture(t),app=await launchApp(t,f),{mint}=f.request;
 const key='__funded_mainnet_launch_originals_v1__:'+mint;
 const original=(await f.ledger.read()).communityExecutions[key];
 for(const patch of [{status:'registered',signature:f.signature},{signature:f.signature},{status:'original-awaiting-finality'},
  {status:'prepared',finalizedFailure:{signature:f.signature,slot:220}}]){
  await f.ledger.update(state=>{state.communityExecutions[key]={...original,...patch};});
  assert.equal((await app.post('recover',{mint})).status,409,JSON.stringify(patch));
 }
});

test('recovery and registration refuse inconsistent restored archive, finality and publication identities',async t=>{
 const f=await finalizedFixture(t,{persistStore}),app=await launchApp(t,f);
 const registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 await registration.archiveSignedMainnetLaunch({...f.options,request:f.registration});
 const {mint,intentHash,proposalHash}=f.registration,identity={mint,intentHash,proposalHash};
 const key='__funded_mainnet_launch_originals_v1__:'+mint;
 await f.ledger.update(state=>{state.communityExecutions[key].signature='3'.repeat(87);});
 assert.equal((await app.post('recover',{mint})).status,409);
 await f.ledger.update(state=>{state.communityExecutions[key].signature=f.signature;});
 assert.equal((await app.post('register',identity)).status,200);
 const original=await f.ledger.read();
 for(const mutate of [
  row=>delete row.finalized,row=>row.finalized.signature='3'.repeat(87),row=>row.finalized.messageHash='a'.repeat(64),
  row=>row.finalized.slot++,(row,launch)=>launch.creatorWallet=mint,(row,launch)=>launch.launchIntentHash='0'.repeat(64),
  (row,launch)=>launch.pumpFeeRoute.transaction='4'.repeat(87),(row,launch)=>launch.onchainVerified=false,
  (row,launch,state)=>delete state.launches[mint]
 ]){
  await f.ledger.update(state=>{
   state.communityExecutions[key]=structuredClone(original.communityExecutions[key]);
   state.launches[mint]=structuredClone(original.launches[mint]);
   mutate(state.communityExecutions[key],state.launches[mint],state);
  });
  assert.equal((await app.post('recover',{mint})).status,409,String(mutate));
  assert.equal((await app.post('register',identity)).status,409,String(mutate));
 }
});

test('session loss while awaiting a save lock refuses unsigned persistence',async t=>{
 const f=await fixture(t,{beforePrepare:true}),app=await launchApp(t,f);
 faults.afterLock=()=>{app.session=null;};
 assert.equal((await app.post('prepare',f.request)).status,401);
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint],undefined);
});

test('session loss retains exact signed contributions without acknowledging a handoff',async t=>{
 const f=await fixture(t),app=await launchApp(t,f),{mint}=f.request;
 const genesis=f.connection.getGenesisHash;
 f.connection.getGenesisHash=async()=>{app.session=null;return genesis();};
 const expectedTransactionHash=digest(Buffer.from(f.prepared.unsignedTransactionBase64,'base64'));
 assert.equal((await app.post('handoff',{...f.registration,expectedTransactionHash})).status,401);
 assert.equal((await f.store.read()).mainnetLaunchIntents[mint].signatureHandoff.transactionBase64,f.registration.transactionBase64);
});

test('session loss during finalized proof cannot publish the retained signed original',async t=>{
 const f=await finalizedFixture(t,{persistStore}),app=await launchApp(t,f);
 const {mint,intentHash,proposalHash}=f.registration;
 const registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 await registration.archiveSignedMainnetLaunch({...f.options,request:f.registration});
 const transaction=f.connection.getTransaction;
 f.connection.getTransaction=async(...args)=>{app.session=null;return transaction(...args);};
 assert.equal((await app.post('register',{mint,intentHash,proposalHash})).status,401);
 const saved=await f.store.read();assert.equal(saved.launches[mint],undefined);
 assert.equal(saved.mainnetLaunchIntents[mint].transactionBase64,f.registration.transactionBase64);
 assert.equal(saved.mainnetLaunchIntents[mint].status,'original-awaiting-finality');
});

test('lost prepare acknowledgement recovers only the same fresh unsigned original',async t=>{
 const f=await fixture(t),app=await launchApp(t,f),{mint}=f.request;
 f.connection.getLatestBlockhashAndContext=()=>assert.fail('A recovered original never renews its lifetime.');
 const recovered=await app.post('recover',{mint});
 assert.equal(recovered.status,200);assert.equal(recovered.data.signingEnabled,false);
 assert.equal(recovered.data.unsignedTransactionBase64,f.prepared.unsignedTransactionBase64);
 assert.deepEqual(recovered.data.requiredSigners,f.prepared.requiredSigners);
 assert.equal(recovered.data.proposalHash,f.prepared.proposalHash);
 f.now+=31000;
 const expired=await app.post('recover',{mint});assert.equal(expired.data.expired,true);
 assert.equal(expired.data.unsignedTransactionBase64,undefined);
});

test('partial launch recovery returns signer progress without either transaction wire',async t=>{
 const f=await fixture(t),app=await launchApp(t,f),{mint}=f.request;
 const unsigned=f.prepared.unsignedTransactionBase64;
 const tx=VersionedTransaction.deserialize(Buffer.from(unsigned,'base64'));
 tx.sign([Keypair.fromSeed(new Uint8Array(32).fill(71))]);
 const transactionBase64=Buffer.from(tx.serialize()).toString('base64');
 const result=await app.post('handoff',{...f.registration,transactionBase64,expectedTransactionHash:digest(Buffer.from(unsigned,'base64'))});
 assert.equal(result.status,200);
 const recovered=await app.post('recover',{mint});
 assert.equal(recovered.status,200);assert.equal(recovered.data.cryptographicallyComplete,false);
 assert.deepEqual(recovered.data.missingSigners,f.prepared.requiredSigners.slice(1));
 assert.equal(recovered.data.transactionHash,digest(Buffer.from(transactionBase64,'base64')));
 for(const wire of [unsigned,transactionBase64])assert.equal(JSON.stringify(recovered.data).includes(wire),false);
});

test('application persists before reply, binds the wallet, and recovers only the durable original across restart',async t=>{
 const f=await fixture(t,{beforePrepare:true}),app=await launchApp(t,f),{mint}=f.request;
 const session=app.session;app.session=null;
 assert.equal((await app.post('prepare',f.request)).status,401);app.session=session;
 assert.equal((await app.post('prepare',f.request,'https://example.com')).status,403);assert.equal(app.reads,0);
 assert.equal((await app.post('prepare',{...f.request,creator:mint})).status,403);
 const prepared=await app.post('prepare',f.request);
 assert.equal(prepared.status,200);assert.equal(prepared.data.signingEnabled,false);
 const row=(await f.store.read()).mainnetLaunchIntents[mint],p=row.proposal;
 assert.equal(prepared.data.unsignedTransactionBase64,p.unsignedTransactionBase64);
 assert.equal(prepared.data.transactionHash,digest(Buffer.from(p.unsignedTransactionBase64,'base64')));
 const identity={mint,intentHash:p.intentHash,proposalHash:p.proposalHash};
 assert.equal((await app.post('prepare',f.request)).status,409);
 app.session={...session,wallet:mint};
 assert.equal((await app.post('recover',{mint})).status,404);app.session=session;
 const wire=VersionedTransaction.deserialize(Buffer.from(p.unsignedTransactionBase64,'base64'));
 wire.sign([71,72,53].map(n=>Keypair.fromSeed(new Uint8Array(32).fill(n))));
 const transactionBase64=Buffer.from(wire.serialize()).toString('base64');
 const result=await app.post('handoff',{...identity,expectedTransactionHash:prepared.data.transactionHash,transactionBase64});
 assert.equal(result.status,200);assert.equal(result.data.cryptographicallyComplete,true);assert.equal(result.data.transportAllowed,false);
 assert.equal(JSON.stringify(result.data).includes(transactionBase64),false);
 await app.runtime.close();
 const restart=await launchApp(t,f);f.now+=31000;
 const recovered=await restart.post('recover',{mint});
 assert.equal(recovered.status,200);assert.equal(recovered.data.transactionHash,digest(Buffer.from(transactionBase64,'base64')));
 assert.equal(recovered.data.expired,true);assert.equal(JSON.stringify(recovered.data).includes(transactionBase64),false);
 assert.equal((await restart.post('register',{...identity,transactionBase64})).status,409);
 assert.equal((await f.store.read()).mainnetLaunchIntents[mint].transactionBase64,undefined);
 f.connection.getTransaction=async()=>null;f.connection.getSignatureStatuses=async()=>({value:[null]});
 assert.equal((await restart.post('register',identity)).status,409);
 assert.equal((await f.store.read()).mainnetLaunchIntents[mint].transactionBase64,transactionBase64);
 assert.equal((await restart.post('recover',{mint})).data.status,'original-awaiting-finality');
});

test('application drains a pending session recheck and refuses a switched creator before durable save',async t=>{
 const f=await fixture(t,{beforePrepare:true}),app=await launchApp(t,f);
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),genesis=f.connection.getGenesisHash;
 f.connection.getGenesisHash=async()=>{entered.resolve();await release.promise;return genesis();};
 const pending=app.post('prepare',f.request);await entered.promise;
 app.runtime.stop();let drained=false;const closing=app.runtime.close().then(()=>{drained=true;});
 try{
  await new Promise(setImmediate);assert.equal(drained,false);
  assert.equal((await app.post('recover',{mint:f.request.mint})).status,503);
  app.session={...app.session,wallet:f.request.mint};
 }finally{release.resolve();await closing;}
 assert.equal((await pending).status,401);
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint],undefined);
});

test('application registers the finalized archived original and replays the same receipt after restart',async t=>{
 const f=await finalizedFixture(t,{persistStore}),app=await launchApp(t,f);
 const registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 await registration.archiveSignedMainnetLaunch({...f.options,request:f.registration});
 const {mint,intentHash,proposalHash}=f.registration,identity={mint,intentHash,proposalHash};
 assert.equal((await app.post('register',{...identity,proposalHash:'0'.repeat(64)})).status,409);
 assert.equal((await f.store.read()).launches[mint],undefined);
 const registered=await app.post('register',identity);
 assert.equal(registered.status,200);assert.equal(registered.data.signature,f.signature);
 assert.equal(registered.data.status,'registered');assert.equal(registered.data.financialAdmission,false);
 await app.runtime.close();f.connection.getTransaction=()=>assert.fail('A registered original must replay without new RPC.');
 const reopened=await launchApp(t,f);
 assert.deepEqual(await reopened.post('register',identity),registered);
 assert.equal((await reopened.post('recover',{mint})).data.signature,f.signature);
 const state=await f.store.read();assert.deepEqual(Object.keys(state.launches),[mint]);
 assert.equal(state.launches[mint].launchProposalHash,proposalHash);assert.equal(state.launches[mint].signature,f.signature);
});

test('a quote, metadata or symbol lease changed after preparation cannot be committed with the old proposal',async t=>{
 const f=await fixture(t,{beforePrepare:true}),m=await loadLaunch('server/mainnet-launch-preparation.mjs',f.release);
 const prepared=await m.prepareMainnetLaunch(f.options);
 await f.ledger.update(state=>{state.launchServiceQuotes[f.request.serviceQuoteId].amountLamports='42';});
 await assert.rejects(m.savePreparedMainnetLaunch({...f.options,prepared}),/quote/i);
 await f.ledger.update(state=>{state.launchServiceQuotes[f.request.serviceQuoteId]=f.serviceQuote;state.launchSymbolReservations={};});
 await assert.rejects(m.savePreparedMainnetLaunch({...f.options,prepared}),/reservation/i);
 await f.ledger.update(state=>{state.launchSymbolReservations=f.state.launchSymbolReservations;});
 await f.control.query("UPDATE devnet_metadata SET payload=payload || '{\"name\":\"Changed\"}'::jsonb WHERE mint=$1",[f.request.mint]);
 await assert.rejects(m.savePreparedMainnetLaunch({...f.options,prepared}),/metadata/i);
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint],undefined);
});

test('durable archive acknowledges the actual retained signed original despite caller wire accessors',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release),request={...f.registration};
 const original=f.registration.transactionBase64;let reads=0;
 Object.defineProperty(request,'transactionBase64',{enumerable:true,get(){return ++reads===8?'AA==':original;}});
 const ack=await registration.archiveSignedMainnetLaunch({...f.options,request});
 const retained=(await f.store.read()).mainnetLaunchIntents[f.request.mint];
 assert.equal(retained.transactionBase64,original);
 assert.equal(ack.signedWireSha256,digest(Buffer.from(original,'base64')));
 assert.equal(ack.signedWireSha256,retained.signedWireSha256);
});

test('direct archive remains owned through actual PostgreSQL work',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 const pending=registration.archiveSignedMainnetLaunch({...f.options,request:f.registration});
 try{assert(processLifecycle.stats().active>0,'The complete archive must be lifecycle-owned before its database read.');}
 finally{await pending;}
 await processLifecycle.drain('operation');
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].signature,f.signature);
});

test('direct registration remains owned while current finalized context is pending',async t=>{
 const f=await fixture(t),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 f.connection.getTransaction=async()=>null;
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),genesis=f.connection.getGenesisHash;
 f.connection.getGenesisHash=async()=>{entered.resolve();await release.promise;return genesis();};
 const pending=registration.registerMainnetLaunch({...f.options,request:f.registration});
 const outcome=pending.then(()=>null,error=>error);
 await entered.promise;let drained=false;const drain=processLifecycle.drain('operation').then(()=>{drained=true;});
 try{await new Promise(setImmediate);assert.equal(drained,false,'Registration must retain its complete pending context proof.');}
 finally{release.resolve();await outcome;await drain;}
 assert.equal((await outcome)?.message,'Original finalized status is unavailable; retain the original without replacement.');
 assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transactionBase64,f.registration.transactionBase64);
});
