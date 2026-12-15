// Real isolated PostgreSQL and private HTTP. Only the bank and wallet are
// synthetic. No validator, external RPC or live credentials participate.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {mountLaunchFixtureAuthority} from '../helpers/custody-source-physical-fixture.mjs';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createPairedClaimJournal} from '../../server/paired-claim-journal.mjs';

async function serve(t,custodyResident,token){
 const service=await createCustodyPreparedExecution({custodyResident});
 const server=createServer((req,res)=>{void service.handle(req,res);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 let stopped=false;
 async function stop(){
  if(stopped)return;stopped=true;
  await new Promise(resolve=>server.close(resolve));service.stop();await service.drain();
 }
 t.after(stop);
 async function call(action,data){
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/custody/paired/'+action,
   {method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(data)});
  const result=await response.json();
  assert.equal(response.status,200,action);assert.equal(result.financialAdmission,false);
  return result;
 }
 return{call,stop};
}

async function exercise(t,kind,token2022){
 const dir=await mkdtemp(join(tmpdir(),'paired-rent-')),tokenFile=join(dir,'token'),token='d'.repeat(48);
 t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(tokenFile,token,{mode:0o400});
 const {keyFile}=await mountLaunchFixtureAuthority(t);
 const f=await custodyPairedWalletFixture(t,{freshKind:kind,keyFile,tokenFile,token2022});
 const {intent:i,accounts,original,native}=f.paired,address=i.addresses.recipientToken;
 const space=token2022?170:165,rent=await f.connection.getMinimumBalanceForRentExemption(space,'finalized');
 assert.equal(i.tokenProgram,String(token2022?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID));
 const credited=accounts.get(address),data=Buffer.from(credited.data);
 assert.equal(data.length,space);assert.equal(credited.lamports,rent);assert.equal(data.readBigUInt64LE(64),BigInt(i.amountUnits));
 data.writeBigUInt64LE(0n,64);f.accounts.set(address,{...credited,data});
 const emptySnapshot={owner:i.tokenProgram,executable:false,lamports:String(rent),dataBase64:data.toString('base64')};
 let opens=0,sends=0,hookFailure;
 const open=fs.openSync;
 t.mock.method(fs,'openSync',function(...args){if(args[0]===keyFile)opens++;return open.apply(this,args);});
 syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 const reservation=async()=>{
  const {rows}=await f.control.query('SELECT payload FROM funded_private.custody_reservations');
  assert.equal(rows.length,1);return rows[0].payload;
 };
 const first=await serve(t,f.custodyOwner,token);
 const {results}=await first.call('prepare',{schemaVersion:1,kind,mint:i.mint,wallet:i.wallet});
 assert.equal(results.length,1);const [p]=results;
 assert.equal(p.status,'awaiting-wallet-signature');assert.equal(p.tokenProgram,i.tokenProgram);
 assert.equal(p.networkFeeLamports,'10000');assert.equal(p.maximumWalletDebitLamports,String(10000+rent));
 const scope={schemaVersion:1,preparationId:p.preparationId,intentId:p.intentId,messageHash:p.messageHash};
 const id={generationId:i.generationId,intentId:p.intentId};
 const prepared=(await f.journal.readIntent(id)).phases.funding;
 assert.equal(prepared.before.version,2);assert.deepEqual(prepared.before.accounts[address],emptySnapshot);
 const tx=Transaction.from(Buffer.from(p.unsignedTransactionBase64,'base64'));
 tx.partialSign(f.paired.keys.wallet);
 const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 assert.equal((await first.call('submit-wallet',{...scope,walletTransactionBase64})).status,'wallet-archived');
 assert.equal(opens,0);
 const expectedRent={address,payer:i.wallet,kind:'destination-ata',space,lamports:String(rent)};
 f.connection.sendRawTransaction=async(raw,options)=>{
  sends++;
  try{
   assert.equal(sends,1);assert.equal(opens,1);assert.equal(options.maxRetries,0);
   const saved=await reservation(),phase=(await f.journal.readIntent(id)).phases.funding;
   assert.equal(saved.original.transactionBase64,Buffer.from(raw).toString('base64'));
   assert.equal(saved.original.transactionBase64,original.transactionBase64);
   assert.equal(saved.request.transactionBase64,walletTransactionBase64);
   assert.equal(saved.signerInvocations.length,1);assert(saved.transport);
   assert.equal(phase.custody.reservationId,saved.reservationId);assert.equal(phase.custody.preparationId,p.preparationId);
   assert.equal(phase.costQuote.version,2);assert.deepEqual(phase.costQuote,saved.quote.quote);
   assert.deepEqual(phase.costQuote.rentItems.find(r=>r.kind==='destination-ata'),expectedRent);
   assert.equal(phase.costQuote.maximumWalletDebitLamports,p.maximumWalletDebitLamports);
   // The last observation still saw an empty token account. The accepted
   // transaction sees it gone and recreates it on the already signed wire.
   assert.deepEqual(f.accounts.get(address).data,data);
   const keys=native.transaction.message.accountKeys.map(String),at=keys.indexOf(address),payer=keys.indexOf(i.wallet);
   assert.equal(native.meta.preBalances[at],0);assert.equal(native.meta.postBalances[at],rent);
   assert(!native.meta.preTokenBalances.some(row=>row.accountIndex===at));
   assert.equal(native.meta.preBalances[payer]-native.meta.postBalances[payer],10000+rent);
   native.slot=f.clock.slot+10;f.transactions.set(original.signature,native);f.clock.slot=native.slot+50;
   for(const [key,value]of accounts)if(value)f.accounts.set(key,value);
  }catch(error){hookFailure=error;throw error;}
  throw Error('Synthetic response lost after paired ATA recreation.');
 };
 const pending=await first.call('execute',scope);if(hookFailure)throw hookFailure;
 assert.equal(pending.status,'verification-pending');assert.equal(sends,1);assert.equal(opens,1);
 const saved=await reservation();assert.equal(saved.transport.status,'uncertain');
 assert(f.transactions.has(original.signature));await first.stop();
 const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident});
 const next=requireDevnetGenerationCustodyResident(owner);f.trackStore(next.store);
 const second=await serve(t,owner,token);
 f.connection.getLatestBlockhashAndContext=async()=>assert.fail('Recovery must never replace the original.');
 f.connection.getFeeForMessage=async()=>assert.fail('Recovery must never requote.');
 const paid=await second.call('recover',scope);
 assert.equal(paid.status,'paid');assert.equal(paid.amountUnits,i.amountUnits);assert.equal(paid.signature,original.signature);
 assert.deepEqual(await second.call('recover',scope),paid);
 const journal=createPairedClaimJournal({store:next.store,connection:f.connection});
 t.after(async()=>{journal.stop();await journal.drain();});
 const claim=await journal.readIntent(id),phase=claim.phases.funding,final=await reservation();
 assert.equal(claim.status,'paid');assert.deepEqual(phase.original.transactionBase64,original.transactionBase64);
 assert.equal(phase.proof.costs.walletRentLamports,String(rent));
 assert.deepEqual(phase.proof.costs.rentItems.find(r=>r.kind==='destination-ata'),expectedRent);
 assert.equal(final.terminal.outcome,'succeeded');assert.equal(final.terminal.actualWalletDebitLamports,p.maximumWalletDebitLamports);
 assert.equal(final.reservationId,saved.reservationId);assert.deepEqual(final.original,saved.original);
 assert.equal(final.signerInvocations.length,1);assert.equal(sends,1);assert.equal(opens,1);
}
async function programs(t,kind){
 for(const token2022 of [false,true])await t.test(kind+(token2022?' Token-2022':' SPL'),inner=>exercise(inner,kind,token2022));
}
test('private paired creator reserves recreation rent despite an existing ATA and recovers only its accepted original',t=>programs(t,'creator'));
test('private paired referral reserves recreation rent despite an existing ATA and recovers only its accepted original',t=>programs(t,'referral'));
