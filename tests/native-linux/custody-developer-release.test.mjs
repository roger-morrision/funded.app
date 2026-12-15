// Synthetic finalized bank and disposable isolated PostgreSQL only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {developerLockAddresses} from '../../developer-token-lock.js';
import {landStandardDeveloperRelease,observeExternalDeveloperRelease} from '../helpers/custody-developer-event.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createPrivateDeveloperWorker} from '../../server/custody-developer-worker.mjs';
import {requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {standardDeveloperConfig} from '../../server/custody-standard-developer.mjs';

test('Standard SOL developer escrow releases only its finalized creator allocation and recovers one uncertain original after restart',async t=>{
 const f=await custodySourcePhysicalFixture(t,{agency:true,developerEscrow:true});
 const {context}=requireDevnetGenerationAdmission(f.generation);
 const open=async custodyResident=>{
  const execution=await createCustodyPreparedExecution({custodyResident});
  const worker=createPrivateDeveloperWorker({custodyResident,execution});
  const close=async()=>{worker.stop();await worker.drain();execution.stop();await execution.drain();};
  t.after(close);return {execution,worker,close};
 };
 const first=await open(f.custodyOwner),mint=f.registration.mint;
 assert.equal(first.worker.enabled,true);assert(standardDeveloperConfig(f.policy.generation.deployment,context.env));
 const vault={schemaVersion:1,preparationId:f.preparation.preparationId};
 f.connection.sendRawTransaction=async bytes=>f.landVault(Buffer.from(bytes).toString('base64')).signature;
 await first.execution.execute(vault);
 assert.equal((await first.execution.recover(vault)).terminalOutcome,'succeeded');
 const saved=(await f.store.read()).launches[mint],lock=saved.developerTokenLock;
 assert.equal(lock.amount,f.developerBaseUnits);assert.equal(lock.creator,saved.creatorWallet);
 assert.equal(lock.unlockAt,lock.lockedAt+300);assert.equal(lock.lockSeconds,300);
 assert.equal(lock.fundingSignature,saved.signature);assert.equal(saved.developerLockSeconds,300);
 assert.equal(String(saved.communityReserve.fundedTokens),'30000000');
 const input={schemaVersion:1,kind:'developer-release-v1',inputs:{mint}},opens=f.keyOpens;
 let releases=0,signature;
 f.connection.sendRawTransaction=async bytes=>{
  assert.equal(++releases,1);signature=landStandardDeveloperRelease(f,bytes,lock);
  throw Error('Synthetic acknowledgement lost after acceptance.');
 };
 f.connection.getBlockTime=async()=>lock.unlockAt-1;
 await assert.rejects(first.execution.prepare(input));
 await assert.rejects(first.execution.prepare({...input,inputs:{mint,creator:f.request.authority}}));
 f.connection.getBlockTime=async()=>lock.unlockAt;
 const account=f.accounts.get(lock.lock);account.data[40]^=1;
 await assert.rejects(first.execution.prepare(input));account.data[40]^=1;
 assert.equal(f.keyOpens,opens);assert.equal(releases,0);
 const preview=await first.execution.prepare(input),target={schemaVersion:1,preparationId:preview.preparationId};
 assert.equal(preview.phase,'release');assert.deepEqual(preview.walletSigners,[]);
 assert.equal((await first.execution.prepare(input)).preparationId,preview.preparationId);
 assert.deepEqual(await first.worker.tick(),{pending:1,failed:0});
 assert.equal(releases,1);assert.equal(f.keyOpens,opens+1);
 await first.close();assert.deepEqual(await first.worker.tick(),{disabled:true});
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});
 f.connection.getBlockHeight=async()=>3000;
 // Stopping a producer seals its repository. Reopen a distinct primary
 // writer against the same retained SQL originals and finalized native bank.
 const nextOwner=await initializeDevnetGenerationCustodyResident({resident:f.resident});
 const {store,generation}=requireDevnetGenerationCustodyResident(nextOwner);
 f.trackStore(store);assert.notEqual(store,f.store);assert.notEqual(generation,f.generation);
 const restarted=await open(nextOwner);
 const journal=createCustodyReservationJournal({store,generation});
 t.after(async()=>{journal.stop();await journal.drain();});
 // The recipient withdraws and closes their ATA before acknowledgement recovery.
 const addresses=developerLockAddresses({mint,creator:lock.creator,programId:lock.programId});
 assert(f.accounts.delete(String(addresses.source)));
 const readAccount=f.connection.getAccountInfoAndContext;
 let freshQuotes=0;
 f.connection.getAccountInfoAndContext=async(address,...rest)=>{
  if(String(address)===lock.lock){freshQuotes++;throw Error('Fresh developer purchase quote must not gate original recovery.');}
  return readAccount.call(f.connection,address,...rest);
 };
 const identity=await restarted.execution.inspectDeveloperIdentity({mint});
 assert.equal(identity.messageHash,preview.messageHash);assert.equal(identity.preparationId,target.preparationId);
 assert.equal(identity.financialAdmission,false);assert(!('unsignedTransactionBase64' in identity));
 await assert.rejects(restarted.execution.inspectDeveloperIdentity({mint,creator:lock.creator}));
 assert.deepEqual(await restarted.worker.tick(),{pending:0,failed:0});
 assert.equal(freshQuotes,0);
 // Prove the sentinel is on the live public fresh-inspection path.
 assert.equal((await restarted.execution.inspectPreparation(input)).preparation.status,'recovery-only');
 assert.equal(freshQuotes,1);
 f.connection.getAccountInfoAndContext=readAccount;
 const terminal=await restarted.execution.recover(target);
 assert.equal(terminal.terminalOutcome,'succeeded');assert.equal(terminal.signature,signature);
 assert.equal(terminal.messageHash,preview.messageHash);assert.equal(terminal.transportState,'uncertain');
 assert.equal((await restarted.execution.prepare(input)).preparationId,preview.preparationId);
 assert.deepEqual(await restarted.execution.execute(target),terminal);
 assert.equal(releases,1);assert.equal(f.keyOpens,opens+1);
 const row=await journal.readOriginal({genesisHash:f.request.genesisHash,authority:f.request.authority,reservationId:terminal.reservationId});
 assert.equal(row.original.signature,signature);assert.equal(row.original.wireHash,terminal.wireHash);
 assert.equal(row.request.adapter.input.intent.amount,lock.amount);assert.deepEqual(row.request.receivingWallets,[lock.creator]);
});

async function delayedPublication(t,releasedBeforeSetup){
 const f=await custodySourcePhysicalFixture(t,{agency:true,developerEscrow:true,releasedBeforeSetup});
 const execution=await createCustodyPreparedExecution({custodyResident:f.custodyOwner});
 t.after(async()=>{execution.stop();await execution.drain();});
 const mint=f.registration.mint,vault={schemaVersion:1,preparationId:f.preparation.preparationId};
 let sends=0;
 f.connection.sendRawTransaction=async bytes=>{
  assert.equal(++sends,1);
  const {signature}=f.landVault(Buffer.from(bytes).toString('base64'));
  if(!releasedBeforeSetup)observeExternalDeveloperRelease(f);
  return signature;
 };
 await execution.execute(vault);
 assert.equal((await execution.recover(vault)).terminalOutcome,'succeeded');
 const saved=(await f.store.read()).launches[mint],lock=saved.developerTokenLock;
 assert.equal(lock.amount,f.developerBaseUnits);assert.equal(lock.creator,saved.creatorWallet);
 assert.equal(lock.fundingSignature,saved.signature);assert.equal(lock.lockSeconds,300);
 assert(!Object.hasOwn(lock,'releasedAt'));
 assert.equal(f.accounts.get(lock.lock).data.readBigInt64LE(96),BigInt(lock.unlockAt));
 const opens=f.keyOpens;
 await assert.rejects(execution.prepare({schemaVersion:1,kind:'developer-release-v1',inputs:{mint}}));
 assert.equal(f.keyOpens,opens);assert.equal(sends,1);
 assert.equal((await execution.recover(vault)).terminalOutcome,'succeeded');
}
test('Standard developer purchase survives an external release before delayed setup',t=>delayedPublication(t,true));
test('Standard developer purchase survives an external release between vault acceptance and publication',t=>delayedPublication(t,false));
