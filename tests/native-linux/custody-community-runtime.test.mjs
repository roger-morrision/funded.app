// Disposable PostgreSQL plus a synthetic bank. No owner key or live RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {createCommunityClaimRuntime} from '../../server/community-claim-runtime.mjs';
import {createAirdropsRoutes} from '../../server/routes/airdrops.mjs';
import {createCustodyPreparedExecution} from '../../server/custody-prepared-execution.mjs';
import {createPrivateCommunityWorker} from '../../server/custody-community-runtime.mjs';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {custodySourcePhysicalFixture} from '../helpers/custody-source-physical-fixture.mjs';
import {migrationBank,installCommunityBank} from '../helpers/custody-community-runtime-fixture.mjs';

test('selected private community capture opens an approved drop and recovers its one accepted delivery after restart',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'w3-read-')),token=join(directory,'synthetic-token');
 t.after(()=>rm(directory,{recursive:true,force:true}));
 await writeFile(token,'c'.repeat(48),{mode:0o400});
 // The app has the real PG reader and pinned custody selector. No endpoint is
 // listening and these GETs must never invoke a custody HTTP action.
 const f=await custodySourcePhysicalFixture(t,{agency:true,community:true,
  selectedAppReferences:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_SIGNER_URL:'http://127.0.0.1:1/',FUNDED_SIGNER_TOKEN_FILE:token},
  residentFinancialReferences:{FUNDED_SIGNER_TOKEN_FILE:token}}),mint=f.registration.mint;
 const open=async custodyResident=>{
  const execution=await createCustodyPreparedExecution({custodyResident});
  const worker=createPrivateCommunityWorker({custodyResident,execution});
  const close=async()=>{worker.stop();await worker.drain();execution.stop();await execution.drain();};
  t.after(close);
  return {execution,worker,close};
 };
 const first=await open(f.custodyOwner);
 const vault={schemaVersion:1,preparationId:f.preparation.preparationId};
 f.connection.sendRawTransaction=async bytes=>f.landVault(Buffer.from(bytes).toString('base64')).signature;
 await first.execution.execute(vault);
 assert.equal((await first.execution.recover(vault)).terminalOutcome,'succeeded');
 const migrationSignature=await migrationBank(f),capture={mint,migrationSignature},opens=f.keyOpens;
 await assert.rejects(first.worker.capture({...capture,amount:'100'}));
 // The first capture must come from canonical pool discovery, not a request.
 assert.deepEqual(await first.worker.tick(),{pending:0,failed:0});
 assert.equal((await f.rewardStore.read()).communityDrops[mint]?.migrationSignature,migrationSignature);
 const result=await first.worker.capture(capture);
 assert.equal(result.status,'prepared');
 assert.equal(result.totalAmount,String(f.reserve.amount));
 assert.deepEqual(await first.worker.capture(capture),result);
 const record=(await f.rewardStore.read()).communityDrops[mint];
 assert.equal(result.root,record.manifest.root);
 assert.equal(record.fundingSignature,(await f.store.read()).launches[mint].signature);
 const bank=installCommunityBank(f,record);
 const prepared=(kind,inputs={mint})=>({schemaVersion:1,kind,inputs});
 await assert.rejects(first.execution.prepare(prepared('community-approval-v1')),/disabled/);
 await assert.rejects(first.execution.prepare(prepared('community-open-v1')),/approval/i);
 assert.equal(f.keyOpens,opens);
 // Model the already-finalized account only. There is no upgrade owner key.
 assert.equal(bank.appOwner.secretKey,undefined);
 bank.rows.set(String(bank.approval),{owner:bank.program,executable:false,data:bank.approvalBytes(),lamports:bank.rent(325)});
 let sends=0,original;
 f.connection.sendRawTransaction=async bytes=>{
  const phase=['open','deliver'][sends++];
  assert(phase,'No replacement or extra dispatch.');
  const wire=Buffer.from(bytes).toString('base64'),{signature}=bank.land(wire,phase);
  if(phase==='deliver'){original={wire,signature};throw Error('Synthetic accepted reply lost.');}
  return signature;
 };
 const opening=await first.execution.prepare(prepared('community-open-v1'));
 const target={schemaVersion:1,preparationId:opening.preparationId};
 // Stop exactly after journal reservation, before even the first signer
 // invocation. The worker must resume this immutable preparation.
 const producer=createCustodyPreparationProducer({custodyResident:f.custodyOwner});
 t.after(async()=>{producer.stop();await producer.drain();});
 const resolved=await producer.resolveForReservation({preparationId:target.preparationId});
 const pristine=await f.journal.reserve(resolved);
 assert.deepEqual(pristine.row.signerInvocations,[]);
 assert.equal(await first.execution.communityUninvoked(target),true);
 assert.equal(f.keyOpens,opens);
 // Dispatch records submitted. Only reconciliation can establish a terminal.
 assert.deepEqual(await first.worker.tick(),{pending:1,failed:0});
 assert.equal(sends,1);assert.equal(f.keyOpens,opens+1);
 const submitted=await f.journal.readOriginal({reservationId:pristine.row.reservationId,
  authority:f.request.authority,genesisHash:f.request.genesisHash});
 assert.equal(submitted.transport.status,'submitted');
 assert.equal(submitted.transport.signature,bank.record.openingSignature);
 assert.equal(submitted.original.messageHash,opening.messageHash);
 assert.equal(submitted.signerInvocations.length,1);
 assert.equal(submitted.terminal,undefined);
 const opened=await first.execution.recover(target);
 assert.equal(opened.terminalOutcome,'succeeded');
 assert.equal(opened.reservationId,pristine.row.reservationId);
 assert.equal(await first.execution.communityUninvoked(target),false);
 assert.equal((await f.rewardStore.read()).communityDrops[mint].openingSignature,bank.record.openingSignature);
 const recipient=String(bank.recipient),delivery=prepared('community-delivery-v1',{mint,recipient});
 await assert.rejects(first.execution.prepare(prepared('community-delivery-v1',{mint,recipient:String(bank.creator.publicKey)})),/eligible/i);
 const preview=await first.execution.prepare(delivery);
 assert.equal((await first.worker.tick()).pending,1);
 assert.equal(sends,2);assert.equal(f.keyOpens,opens+2);
 assert.equal(await first.execution.communityUninvoked({schemaVersion:1,preparationId:preview.preparationId}),false);
 await first.close();
 const next=await initializeDevnetGenerationCustodyResident({resident:f.resident}),{store}=requireDevnetGenerationCustodyResident(next);
 f.trackStore(store);
 const second=await open(next);
 assert.deepEqual(await second.worker.tick(),{pending:0,failed:0});
 const recovered=await second.execution.recover({schemaVersion:1,preparationId:preview.preparationId});
 assert.equal(recovered.terminalOutcome,'succeeded');assert.equal(recovered.messageHash,preview.messageHash);
 const row=await f.journal.readOriginal({reservationId:recovered.reservationId,authority:f.request.authority,genesisHash:f.request.genesisHash});
 assert.equal(row.original.transactionBase64,original.wire);assert.equal(row.original.signature,original.signature);
 assert.equal(row.terminal.actualAuthorityDebitLamports,String(5000+bank.rent(92)+bank.rent(170)));
 assert.equal(bank.rows.get(String(bank.destination)).data.readBigUInt64LE(64),BigInt(f.reserve.amount));
 assert.equal(bank.rows.get(String(bank.dropToken)).data.readBigUInt64LE(64),0n);
 assert.equal((await second.execution.recover(target)).terminalOutcome,'succeeded');
 assert.equal((await second.execution.prepare(delivery)).preparationId,preview.preparationId);
 const noLegacyKey=()=>assert.fail('No app signer or current eligibility lookup');
 const read={store:f.appStore,automaticRewardStore:f.rewardStore,solanaCluster:'devnet',
  solanaRpcUrl:'http://127.0.0.1:1/',v3AuthorityKeypair:noLegacyKey,getPrimaryRich:noLegacyKey};
 const communityClaimService=createCommunityClaimRuntime(read);
 const service=await communityClaimService(mint);
 assert.deepEqual(Object.keys(service).sort(),['prepared','recipientProof']);
 assert.equal((await service.prepared(mint)).openingSignature,opened.signature);
 const {handle}=createAirdropsRoutes({...read,communityClaimService,clientKey:()=> 'synthetic-community',
  makeReserveConnection:()=>f.connection,requireAuthorized:req=>req===statusRequest,
  respond:(res,status,data)=>Object.assign(res,{status,data})});
 const statusRequest={method:'GET'};
 const query=async(path,req={method:'GET'})=>{
  const res={};
  assert.equal(await handle(req,res,new URL('/api/airdrops/'+path,'https://example.invalid')),true);
  assert.equal(res.status,200,JSON.stringify(res.data));
  return res.data;
 };
 const status=await query('claims/status?mint='+mint,statusRequest);
 assert.equal(status.status,'opened');assert.equal(status.root,record.manifest.root);
 const paid=await query('allocation?mint='+mint+'&wallet='+recipient);
 assert.equal(paid.status,'claimed');assert.equal(paid.amount,String(f.reserve.amount));assert.equal(paid.payment,String(bank.payment));
 assert.equal(paid.delivery.mode,'automatic');
 const excluded=await query('allocation?mint='+mint+'&wallet='+String(bank.creator.publicKey));
 assert.equal(excluded.status,'ineligible');
 const reserves=await query('reserves?mint='+mint);
 const [reserve]=reserves.reserves;
 assert.equal(reserve?.verified,true,JSON.stringify(reserves));
 assert.equal(reserve.dropOpeningSignature,opened.signature);assert.equal(reserve.merkleRoot,record.manifest.root);
 assert.equal(reserve.claimedBaseUnits,String(f.reserve.amount));assert.equal(reserve.claimedWalletCount,1);
 assert.equal(reserve.remainingBaseUnits,'0');
 assert.equal(sends,2);assert.equal(f.keyOpens,opens+2);
});
