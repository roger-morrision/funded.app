// Private loopback HTTP and real isolated PG. Every key and native RPC here
// belongs to the synthetic QA bank. No external connection or real signer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,Transaction} from '@solana/web3.js';
import {mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {createCustodyPairedIntake} from '../../server/custody-paired-intake.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';

async function exercise(t,kind,mode='paid'){
 const dir=await mkdtemp(join(tmpdir(),'paired-private-')),tokenFile=join(dir,'token'),token='c'.repeat(48);
 await writeFile(tokenFile,token,{mode:0o400});t.after(()=>rm(dir,{recursive:true,force:true}));
 // The durability wrapper binds each client query on its first checkout.
 // Install before fixture construction and only arm for the target call.
 const enteredSeal=Promise.withResolvers(),resumeSeal=Promise.withResolvers();
 let pauseSeal=false;
 if(mode==='late-seal'){
  const query=pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype,'query',function(...args){
   if(pauseSeal&&args[0]==='SELECT pg_catalog.pg_advisory_xact_lock(8249814351::bigint)'){
    pauseSeal=false;enteredSeal.resolve();return resumeSeal.promise.then(()=>query.apply(this,args));
   }
   return query.apply(this,args);
  });
 }
 const {keyFile}=await mountLaunchFixtureAuthority(t);
 const f=await custodyPairedWalletFixture(t,{freshKind:kind,keyFile,tokenFile}),i=f.paired.intent;
 const generationId=i.generationId;
 let opens=0,sends=0;const open=fs.openSync;
 t.mock.method(fs,'openSync',function(...args){if(args[0]===keyFile)opens++;return open.apply(this,args);});
 syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 const rows=async()=>(await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows.map(v=>v.payload);
 async function start(custodyResident){
  const service=await createCustodyPreparedExecution({custodyResident});
  const server=createServer((req,res)=>{void service.handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
  let stopped=false;
  async function stop(){if(stopped)return;stopped=true;await new Promise(resolve=>server.close(resolve));service.stop();await service.drain();}
  t.after(stop);
  const call=async(action,data,status=200,auth=token)=>{
   const reply=await fetch('http://127.0.0.1:'+server.address().port+'/custody/paired/'+action,{method:'POST',headers:{authorization:'Bearer '+auth},body:JSON.stringify(data)});
   const result=await reply.json();assert.equal(reply.status,status,action+' '+JSON.stringify(result));
   if(status===200)assert.equal(result.financialAdmission,false);return result;
  };
  return{call,stop};
 }
 const first=await start(f.custodyOwner);let {call}=first;
 async function restart(){
  const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident});
  const actual=requireDevnetGenerationCustodyResident(owner);f.trackStore(actual.store);
  return{owner,actual,service:await start(owner)};
 }
 const selector={schemaVersion:1,kind,mint:i.mint,wallet:i.wallet};
 await call('prepare',selector,401,'wrong');await call('prepare',{...selector,kind:'x'},503);
 await call('prepare',{...selector,amountUnits:'1'},503);
 if(mode==='unsealed'||mode==='late-seal'){
  const inventory=async()=> (await f.control.query(`SELECT
   (SELECT count(*)::int FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases') AS aliases,
   (SELECT count(*)::int FROM funded_private.sealed_entities WHERE bucket='custodyPreparations') AS seals,
   (SELECT count(*)::int FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials') AS partials,
   (SELECT count(*)::int FROM funded_private.custody_reservation_aliases) AS reservations`)).rows[0];
  const empty=await inventory();assert.equal(empty.partials,0);assert.equal(empty.reservations,0);
  let delayed;
  if(mode==='late-seal'){
   // Pause only the first archive transaction, after the live native check
   // and before obtaining the real PG lock. The competing owner can expire.
   pauseSeal=true;delayed=call('prepare',selector,503);
   await Promise.race([enteredSeal.promise,delayed.then(()=>assert.fail('Expected paired seal to reach its archive lock.'))]);
  }else{
   // Interrupt the live check between the two separate durable commits.
   f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});
   await call('prepare',selector,503);await first.stop();
  }
  let original,fresh;
  try{
   const result=await f.control.query('SELECT payload FROM funded_private.paired_claim_journal');
   assert.equal(result.rowCount,1);original=result.rows[0].payload;
   assert.equal(original.status,'prepared');assert.equal(original.revision,1);
   assert.deepEqual(await inventory(),empty);
   const next=await restart();f.clock.slot+=100;
   const nextHash=String(Keypair.fromSeed(new Uint8Array(32).fill(61)).publicKey);
   f.connection.getBlockHeight=async()=>501;
   f.connection.isBlockhashValid=async hash=>({context:{slot:f.clock.slot+1},value:hash===nextHash});
   f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:nextHash,lastValidBlockHeight:800}});
   fresh=(await next.service.call('prepare',selector)).results[0];
   assert.equal(fresh.status,'awaiting-wallet-signature');
   assert.notEqual(fresh.intentId,original.intentId);assert.notEqual(fresh.messageHash,original.phases.funding.messageHash);
  }finally{resumeSeal.resolve();if(delayed)await delayed;}
  const expired=await f.journal.readIntent({generationId,intentId:original.intentId});
  assert.equal(expired.status,'expired');assert.equal(expired.revision,2);
  const {unsignedExpiry,...prior}=expired.phases.funding;assert.deepEqual(prior,original.phases.funding);
  assert.equal(unsignedExpiry.archiveState,'unsealed');assert.equal(unsignedExpiry.preparationId,null);
  assert.equal(unsignedExpiry.messageHash,prior.messageHash);assert.match(unsignedExpiry.walletAlias,/^[0-9a-f]{64}$/);
  assert.equal(unsignedExpiry.blockhash,prior.before.blockhash);assert.equal(unsignedExpiry.finalizedBlockHeight,501);
  assert.ok(unsignedExpiry.invalidAtSlot>=prior.before.slot);
  assert.deepEqual(await inventory(),{...empty,seals:empty.seals+1,aliases:empty.aliases+1});
  const archived=await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[fresh.preparationId]);
  assert.equal(archived.rows[0].payload.pairedIntentId,fresh.intentId);
  assert.equal((await rows()).length,0);assert.equal(opens,0);assert.equal(sends,0);return;
 }
 if(mode==='inspect'){
  const {generation}=requireDevnetGenerationCustodyResident(f.custodyOwner);
  const {generationIdentityDigest}=generation.publicDescriptor();
  const inspect={...selector,generationId,generationIdentityDigest,expiresAt:Date.now()+60000,original:null};
  assert.deepEqual((await call('inspect',inspect)).results,[]);
  const {results:[p]}=await call('prepare',selector);
  assert.equal(p.blockhash,f.paired.before.blockhash);assert.equal(p.lastValidBlockHeight,500);
  const original={preparationId:p.preparationId,intentId:p.intentId,messageHash:p.messageHash};
  const bound={...inspect,original};
  const check=async(send,status)=>{
   const response=await send('inspect',bound);assert.equal(response.results.length,1);
   const [item]=response.results;assert.equal(item.wallet,i.wallet);assert.equal(item.status,status);
   assert.equal(item.messageHash,p.messageHash);assert.equal(item.unsignedTransactionBase64,undefined);
   assert.equal(item.walletTransactionBase64,undefined);assert.equal(item.signerInvocations,undefined);
  };
  const tx=Transaction.from(Buffer.from(p.unsignedTransactionBase64,'base64'));
  tx.partialSign(f.paired.keys.wallet);
  // Inspect and archive do not depend on minting a new quote or lifetime.
  f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Unexpected new blockhash.');
  await check(call,'prepared');
  for(const patch of [{wallet:i.authority},{kind:'referral'},{mint:i.quoteMint},{expiresAt:0},
   {original:{...original,intentId:'b'.repeat(64)}},{original:{...original,messageHash:'c'.repeat(64)}}])
   await call('inspect',{...bound,...patch},503);
  const scope={schemaVersion:1,...original};
  await call('submit-wallet',{...scope,walletTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')});
  await check(call,'wallet-archived');assert.equal((await rows()).length,0);
  const intake=createCustodyPairedIntake({custodyResident:f.custodyOwner});
  const reserved=await intake.resolve(scope,true);assert.equal(reserved.execute,true);intake.stop();await intake.drain();
  await first.stop();const next=await restart();await check(next.service.call,'uninvoked');
  const [record]=await rows();assert.deepEqual(record.signerInvocations,[]);assert.equal(opens,0);assert.equal(sends,0);return;
 }
 const {results:[p]}=await call('prepare',selector);
 assert.equal(p.status,'awaiting-wallet-signature');assert.equal(p.intendedAmountUnits,i.amountUnits);
 assert.equal(p.quoteMint,i.quoteMint);assert.equal(p.tokenProgram,i.tokenProgram);assert.equal(p.decimals,i.decimals);
 const scope={schemaVersion:1,preparationId:p.preparationId,intentId:p.intentId,messageHash:p.messageHash};
 assert.equal((await call('recover',scope)).status,'prepared');
 await call('execute',scope,503);assert.equal(opens,0);assert.equal((await rows()).length,0);
 const tx=Transaction.from(Buffer.from(p.unsignedTransactionBase64,'base64'));
 assert.deepEqual(tx.signatures.map(s=>String(s.publicKey)),[i.wallet,i.authority]);
 tx.partialSign(f.paired.keys.wallet);
 const approval={...scope,walletTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')};
 await call('submit-wallet',{...approval,messageHash:'1'.repeat(64)},503);
 if(mode==='expire'||mode==='race'){
  f.clock.slot+=100;
  const lifetime=tx.recentBlockhash,nextHash=String(Keypair.fromSeed(new Uint8Array(32).fill(61)).publicKey);
  let height=500,valid=false;
  f.connection.getBlockHeight=async()=>height;
  f.connection.isBlockhashValid=async hash=>({context:{slot:f.clock.slot+1},value:hash!==lifetime||valid});
  f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash:nextHash,lastValidBlockHeight:800}});
  assert.equal((await call('recover',scope)).status,'prepared','Last valid height is inclusive.');
  height=501;valid=true;assert.equal((await call('recover',scope)).status,'prepared');valid=false;
  if(mode==='race'){
   const entered=Promise.withResolvers(),resume=Promise.withResolvers(),original=f.connection.isBlockhashValid;
   let pause=true;f.connection.isBlockhashValid=async(...args)=>{
    if(pause){pause=false;entered.resolve();await resume.promise;}return original(...args);
   };
   const recovering=call('recover',scope);
   await entered.promise;
   try{assert.equal((await call('submit-wallet',approval)).status,'recovery-only');}finally{resume.resolve();}
   assert.equal((await recovering).status,'wallet-archived');
   const open=await f.journal.readIntent({generationId,intentId:p.intentId});
   assert.equal(open.status,'prepared');assert.equal(open.phases.funding.unsignedExpiry,undefined);
   const retry=await call('prepare',selector);assert.equal(retry.results[0].preparationId,p.preparationId);
   assert.equal(retry.results[0].unsignedTransactionBase64,undefined);
  }else{
   assert.equal((await call('recover',scope)).status,'expired');
   const expired=await f.journal.readIntent({generationId,intentId:p.intentId});
   assert.equal(expired.status,'expired');assert.equal(expired.phases.funding.unsignedExpiry.finalizedBlockHeight,501);
   assert.equal(expired.phases.funding.unsignedExpiry.blockhash,lifetime);
   const {results:[fresh]}=await call('prepare',selector);assert.equal(fresh.status,'awaiting-wallet-signature');
   assert.notEqual(fresh.intentId,p.intentId);assert.notEqual(fresh.preparationId,p.preparationId);assert.notEqual(fresh.messageHash,p.messageHash);
   assert.equal((await call('submit-wallet',approval)).status,'recovery-only');
   await call('submit-wallet',{...approval,preparationId:fresh.preparationId,intentId:fresh.intentId,messageHash:fresh.messageHash},503);
   await call('execute',scope,503);assert.equal((await call('recover',scope)).status,'expired');
   assert.equal((await call('recover',{schemaVersion:1,preparationId:fresh.preparationId,intentId:fresh.intentId,messageHash:fresh.messageHash})).status,'prepared');
   const retained=await f.journal.readIntent({generationId,intentId:p.intentId});assert.deepEqual(retained,expired);
  }
  assert.equal((await rows()).length,0);assert.equal(opens,0);assert.equal(sends,0);return;
 }
 assert.equal((await call('submit-wallet',approval)).status,'wallet-archived');
 assert.equal((await call('recover',scope)).status,'wallet-archived');
 assert.equal((await rows()).length,0);assert.equal(opens,0);
 let running=first,failedLanding;
 if(mode==='resume'){
  const intake=createCustodyPairedIntake({custodyResident:f.custodyOwner});
  const reserved=await intake.resolve(scope,true);assert.equal(reserved.execute,true);
  intake.stop();await intake.drain();await first.stop();
  const [prior]=await rows();assert.equal(prior.reservationId,reserved.reservationId);
  assert.deepEqual(prior.signerInvocations,[]);assert.equal(prior.revision,1);assert.equal(opens,0);assert.equal(sends,0);
  running=(await restart()).service;call=running.call;
  assert.equal((await call('recover',scope)).status,'verification-pending');
  assert.equal(opens,0);assert.equal(sends,0);assert.deepEqual((await rows())[0],prior);
 }
 f.connection.sendRawTransaction=async(raw,options)=>{
  sends++;assert.equal(sends,1);assert.equal(options.maxRetries,0);assert.equal(opens,1);
  const [saved]=await rows();assert.equal(saved.original.transactionBase64,Buffer.from(raw).toString('base64'));
  assert.equal(saved.request.transactionBase64,approval.walletTransactionBase64);
  assert.equal(saved.signerInvocations.length,1);assert(saved.transport);
  const work=await f.journal.readIntent({generationId,intentId:p.intentId});
  assert.equal(work.phases.funding.walletApproval.transactionBase64,approval.walletTransactionBase64);
  assert.equal(work.phases.funding.custody.reservationId,saved.reservationId);
  assert.equal(work.phases.funding.signing,undefined);
  assert.equal(Buffer.from(raw).toString('base64'),f.paired.original.transactionBase64);
  const native=f.paired.native;native.slot=f.clock.slot+10;
  if(mode==='failed'){
   const meta={...native.meta,err:{InstructionError:[0,'InvalidArgument']},postBalances:[...native.meta.preBalances],postTokenBalances:structuredClone(native.meta.preTokenBalances)};
   meta.postBalances[0]-=meta.fee;failedLanding={...native,meta};
   throw Error('Synthetic ambiguous response before failure is observable.');
  }
  f.transactions.set(f.paired.original.signature,native);f.clock.slot=native.slot+50;
  for(const [address,value]of f.paired.accounts)if(value)f.accounts.set(address,value);
  throw Error('Synthetic response lost after bank acceptance.');
 };
 assert.equal((await call('execute',scope)).status,'verification-pending');
 assert.equal(sends,1);assert.equal(opens,1);if(mode==='failed'){
  assert(failedLanding);assert.equal((await call('recover',scope)).status,'verification-pending');
  assert.equal((await call('execute',scope)).status,'verification-pending');assert.equal(sends,1);assert.equal(opens,1);
  assert.equal((await rows())[0].terminal,undefined);
  f.clock.slot=failedLanding.slot+50;f.transactions.set(f.paired.original.signature,failedLanding);
 }else assert(f.transactions.has(f.paired.original.signature),'Expected exact original to reach the synthetic bank.');
 const [saved]=await rows();assert.equal(saved.signerInvocations.length,1);assert.equal(saved.transport.status,'uncertain');
 const bound=await f.journal.readIntent({generationId,intentId:p.intentId});
 await assert.rejects(f.journal.reserveSigning({generationId,intentId:p.intentId,phase:'funding',expectedRevision:bound.revision,
  messageHash:p.messageHash,costQuote:bound.phases.funding.costQuote}),/already exists/);
 await assert.rejects(f.writer.query(`UPDATE funded_private.paired_claim_journal SET revision=revision+1,
  payload=jsonb_set(payload #- '{phases,funding,custody}','{revision}',to_jsonb(revision+1))
  WHERE generation_id=$1 AND intent_id=$2`,[generationId,p.intentId]),/Paired original evidence changed/);
 for(const field of ['preparationId','reservationId']){
  await assert.rejects(f.writer.query(`UPDATE funded_private.paired_claim_journal SET revision=revision+1,
   payload=jsonb_set(jsonb_set(payload,'{revision}',to_jsonb(revision+1)),ARRAY['phases','funding','custody',$3::text],to_jsonb($4::text))
   WHERE generation_id=$1 AND intent_id=$2`,[generationId,p.intentId,field,'0'.repeat(64)]),/Paired original evidence changed/);
 }
 assert.deepEqual((await f.journal.readIntent({generationId,intentId:p.intentId})).phases.funding.custody,bound.phases.funding.custody);
 await running.stop();
 const {actual,service:second}=await restart();
 const latest=f.connection.getLatestBlockhashAndContext,fee=f.connection.getFeeForMessage;
 f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Recovery must never ask for a replacement lifetime.');
 f.connection.getFeeForMessage=async()=>assert.fail('Recovery must never requote.');
 const paid=await second.call('recover',scope);
 if(mode==='failed'){
  assert.equal(paid.status,'failed');assert.equal(paid.networkFeeLamports,'10000');assert.equal(paid.amountUnits,undefined);
  assert.equal(paid.signature,f.paired.original.signature);assert.deepEqual(await second.call('execute',scope),paid);
  const retained=await f.journal.readIntent({generationId,intentId:p.intentId});
  assert.equal(retained.status,'failed');assert.equal(retained.phases.funding.failure.feeLamports,'10000');
  assert.equal(retained.phases.funding.original.transactionBase64,saved.original.transactionBase64);
  assert.equal(retained.phases.funding.proof,undefined);
  f.connection.getLatestBlockhashAndContext=latest;f.connection.getFeeForMessage=fee;
  await second.call('prepare',selector,503);
  const final=await rows();assert.equal(final.length,1);assert.equal(final[0].terminal.outcome,'failed');
  assert.deepEqual(final[0].aliases,saved.aliases);assert.equal(sends,1);assert.equal(opens,1);
  return;
 }
 assert.equal(paid.status,'paid');assert.equal(paid.amountUnits,i.amountUnits);assert.equal(paid.signature,f.paired.original.signature);
 assert.equal(paid.wallet,i.wallet);assert.equal(paid.level,i.level);
 assert.deepEqual(await second.call('execute',scope),paid);
 const journal=createPairedClaimJournal({store:actual.store,connection:f.connection});t.after(async()=>{journal.stop();await journal.drain();});
 const retained=await journal.readIntent({generationId,intentId:p.intentId});
 assert.equal(retained.status,'paid');assert.equal(retained.phases.funding.original.transactionBase64,saved.original.transactionBase64);
 assert.equal(retained.phases.funding.proof.amountUnits,i.amountUnits);assert.equal(retained.phases.funding.proof.recipientOwner,i.wallet);
 const final=await rows();assert.equal(final.length,1);assert.equal(final[0].reservationId,saved.reservationId);
 assert.equal(final[0].terminal.outcome,'succeeded');assert.equal(final[0].signerInvocations.length,1);
 assert.equal(opens,1);assert.equal(sends,1);
}
test('private paired creator funding retains one wallet-first original through accepted send and restart',t=>exercise(t,'creator'));
test('private paired referral funding retains one wallet-first original through accepted send and restart',t=>exercise(t,'referral'));
test('paired unsigned expiry preserves old evidence and a late wallet cannot bind its fresh successor',t=>exercise(t,'creator','expire'));
test('paired approval archived during expiry blocks retirement and a fresh wallet prompt',t=>exercise(t,'creator','race'));
test('paired restart explicitly resumes only a committed never-invoked wallet-first reservation',t=>exercise(t,'referral','resume'));
test('paired ambiguous send stays pending until an exact failed terminal records the fee without reauthorization',t=>exercise(t,'creator','failed'));
test('paired restart retires a finalized expired intent interrupted before its first wallet seal',t=>exercise(t,'creator','unsealed'));
test('paired unsigned expiry fences a delayed first wallet seal after a new prompt wins',t=>exercise(t,'referral','late-seal'));
test('paired private inspection recovers the exact owner before any fresh quote or signer invocation',t=>exercise(t,'creator','inspect'));
