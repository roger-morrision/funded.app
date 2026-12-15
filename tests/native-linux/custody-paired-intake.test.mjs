// Private loopback HTTP and real isolated PG. Every key and native RPC here
// belongs to the synthetic QA bank. No external connection or real signer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Transaction} from '@solana/web3.js';
import {mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';

async function exercise(t,kind){
 const dir=await mkdtemp(join(tmpdir(),'paired-private-')),tokenFile=join(dir,'token'),token='c'.repeat(48);
 await writeFile(tokenFile,token,{mode:0o400});t.after(()=>rm(dir,{recursive:true,force:true}));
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
 const first=await start(f.custodyOwner),{call}=first;
 const selector={schemaVersion:1,kind,mint:i.mint,wallet:i.wallet};
 await call('prepare',selector,401,'wrong');await call('prepare',{...selector,kind:'x'},503);
 await call('prepare',{...selector,amountUnits:'1'},503);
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
 assert.equal((await call('submit-wallet',approval)).status,'wallet-archived');
 assert.equal((await call('recover',scope)).status,'wallet-archived');
 assert.equal((await rows()).length,0);assert.equal(opens,0);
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
  f.transactions.set(f.paired.original.signature,native);f.clock.slot=native.slot+50;
  for(const [address,value]of f.paired.accounts)if(value)f.accounts.set(address,value);
  throw Error('Synthetic response lost after bank acceptance.');
 };
 assert.equal((await call('execute',scope)).status,'verification-pending');
 assert.equal(sends,1);assert.equal(opens,1);assert(f.transactions.has(f.paired.original.signature),'Expected exact original to reach the synthetic bank.');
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
 await first.stop();
 const next=await initializeDevnetGenerationCustodyResident({resident:f.resident}),actual=requireDevnetGenerationCustodyResident(next);
 f.trackStore(actual.store);const second=await start(next);
 f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Recovery must never ask for a replacement lifetime.');
 f.connection.getFeeForMessage=async()=>assert.fail('Recovery must never requote.');
 const paid=await second.call('recover',scope);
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
