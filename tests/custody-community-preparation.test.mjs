import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {custodyNativeCommunityFixture} from './helpers/custody-native-community-fixture.mjs';
import {communityArchiveFixture} from './readiness/community-archive-fixture.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {verifyCustodyCommunityQuote,verifyCustodyCommunityTerminal} from '../server/custody-native-community-adapter.mjs';

const quote=(bank,request)=>verifyCustodyCommunityQuote({
  context:{connection:bank.connection,generation:null},request,wire:decodeCustodyWire(request.transactionBase64),
});
// Synthetic in-memory bank only. The fixture has no network transport.
function land(bank,phase,request=bank.preparation(phase).request){
  const tx=Transaction.from(Buffer.from(request.transactionBase64,'base64'));
  tx.sign(phase==='approve'?bank.appOwner:bank.authority);
  const transactionBase64=tx.serialize().toString('base64');
  return {transactionBase64,signature:bank.land(transactionBase64,phase).signature};
}

test('community close binds the native remainder owner when capture omitted optional owner fields',async t=>{
  const bank=custodyNativeCommunityFixture();
  delete bank.record.appOwner;
  delete bank.record.remainderOwner;
  land(bank,'approve');
  land(bank,'open');
  t.mock.method(Date,'now',()=>1000*(bank.record.manifest.expiresAt+1));
  const {request}=bank.preparation('close');
  const facts=await quote(bank,request);
  assert.equal(facts.source.communityBefore.closeIntent.remainderOwner,String(bank.appOwner.publicKey));
  request.receivingWallets=[String(bank.recipient)];
  await assert.rejects(quote(bank,request),/receiving wallets/);
});
test('community payment rejects a changed native drop owner even without duplicate owner fields',async()=>{
  const bank=custodyNativeCommunityFixture();
  delete bank.record.appOwner;
  delete bank.record.remainderOwner;
  land(bank,'approve');
  land(bank,'open');
  bank.recipient.toBuffer().copy(bank.rows.get(String(bank.drop)).data,72);
  await assert.rejects(quote(bank,bank.preparation('deliver').request),/native.*owner/i);
});

test('community preparation replays the saved signed migration archive after restart and refuses substituted roots or code',async t=>{
  const f=await communityArchiveFixture(t),saved=await f.service().prepare(f.input);
  const record=await f.reopen().prepared(f.input.mint);
  assert.deepEqual(record,saved);
  const {readCustodyCommunityArchive}=await import('../server/custody-native-community-adapter.mjs');
  const read=(r,programDataSha256='11'.repeat(32))=>readCustodyCommunityArchive({directory:f.directory,record:r,programDataSha256});
  const replay=await read(record);
  assert.equal(replay.qualifiedExactBank,true);
  assert.deepEqual(replay.snapshot,record.snapshot);
  assert.deepEqual(record.manifest.leaves.map(l=>l.amount).sort(),['100000','900000']);
  for(const mutate of [r=>{r.manifest.root='0'.repeat(64);},r=>{r.snapshot.accounts[0].balance='1';},
    r=>{r.snapshotEvidence.sha256='0'.repeat(64);},r=>{r.snapshotBasis='devnet-qa-cutoff';}]){
    const changed=structuredClone(record);
    mutate(changed);
    await assert.rejects(read(changed));
  }
  await assert.rejects(read(record,'22'.repeat(32)),/program/i);
  assert.deepEqual(await f.reopen().prepared(f.input.mint),saved);
});
const kindOf={approve:'community-approval-v1',open:'community-open-v1',deliver:'community-delivery-v1',close:'community-close-v1'};
function previewOptions(bank,phase,recipient=String(bank.recipient)){
  const {generationId,generationIdentityDigest,genesisHash,authority,sources,adapter}=bank.preparation('approve').request;
  const {input:{programId,programDataSha256,mint,blockhash,lastValidBlockHeight,appOwner}}=adapter;
  return {binding:{generationId,generationIdentityDigest,genesisHash,authority},sourceHash:sources[0].sourceHash,
    programId,programDataSha256,appOwner,blockhash,lastValidBlockHeight,connection:bank.connection,record:bank.record,
    kind:kindOf[phase],inputs:phase==='deliver'?{mint,recipient}:{mint}};
}

test('typed community selectors refuse invented recipients, extra approval fields and unowned generation handles',async()=>{
  const {parseCommunityPreparation,prepareCustodyCommunityRequest,previewCommunityPreparation}=await import('../server/custody-community-preparation.mjs');
  const bank=custodyNativeCommunityFixture(),options=previewOptions(bank,'deliver');
  const {kind,inputs,blockhash,lastValidBlockHeight}=options;
  assert.deepEqual(parseCommunityPreparation({kind,inputs}),{kind,inputs});
  for(const change of [{leaf:{}},{amount:'1'},{record:bank.record},{appOwner:inputs.recipient},{approval:true}]){
    assert.throws(()=>parseCommunityPreparation({kind,inputs:{...inputs,...change}}),/fields/);
  }
  for(const bad of ['__proto__','constructor','toString','community-claim-v1',null])assert.throws(()=>parseCommunityPreparation({kind:bad,inputs}));
  let reads=0;
  assert.throws(()=>parseCommunityPreparation({kind,inputs:{mint:inputs.mint,get recipient(){reads++;return inputs.recipient;}}}));
  assert.equal(reads,0);
  await assert.rejects(prepareCustodyCommunityRequest({store:{},generation:{},kind,inputs,blockhash,lastValidBlockHeight}),/actual private devnet generation/i);
  await assert.rejects(previewCommunityPreparation(previewOptions(bank,'deliver',String(bank.creator.publicKey))),/eligible/i);
});

test('private community preview requires native approval and rechecks a retained leaf, exact debit, duplicate and expiry',async t=>{
  const {previewCommunityPreparation,communityPreparationSigner}=await import('../server/custody-community-preparation.mjs');
  const bank=custodyNativeCommunityFixture({tokenDecimals:6,token2022:true});
  const preview=phase=>previewCommunityPreparation(previewOptions(bank,phase));
  const approval=await preview('approve');
  assert.deepEqual(approval,bank.preparation('approve').request);
  assert.equal((await quote(bank,approval)).additionalCustodyPayers[0].maximumDebitLamports,String(bank.rent(325)+5000));
  await assert.rejects(preview('open'),/approval/i);
  land(bank,'approve',approval);
  await assert.rejects(preview('approve'),/proof-only/i);
  const opening=await preview('open');
  assert.deepEqual(opening,bank.preparation('open').request);
  land(bank,'open',opening);
  await assert.rejects(preview('open'),/recovery-only/i);
  const request=await preview('deliver'),facts=await quote(bank,request);
  const retained=JSON.parse(JSON.stringify(request)),options=previewOptions(bank,'deliver');
  const signer=request=>communityPreparationSigner({kind:options.kind,inputs:options.inputs,appOwner:options.appOwner,request});
  assert.equal(signer(retained),bank.record.authority);
  assert.deepEqual(decodeCustodyWire(request.transactionBase64).signatures,[]);
  assert.equal(facts.quote.maximumAuthorityDebitLamports,String(5000+bank.rent(92)+bank.rent(170)));
  assert.equal(request.adapter.input.leaf.amount,'100000000');
  const redirected=structuredClone(retained);
  redirected.receivingWallets=[String(bank.creator.publicKey)];
  assert.throws(()=>signer(redirected));
  const original=land(bank,'deliver',request),messageHash=decodeCustodyWire(request.transactionBase64).messageHash;
  const descriptor={request:retained,quote:{quote:facts.quote,nativeSource:facts.source},original,messageHash};
  const reopen=()=>verifyCustodyCommunityTerminal({context:{connection:bank.connection},descriptor:JSON.parse(JSON.stringify(descriptor))});
  const proof=await reopen();
  assert.equal(proof?.outcome,'succeeded');
  assert.equal(proof.actualAuthorityDebitLamports,facts.quote.maximumAuthorityDebitLamports);
  assert.equal(proof.nativeEvidence.rentLamports,String(bank.rent(92)+bank.rent(170)));
  assert.equal(bank.rows.get(String(bank.destination)).data.readBigUInt64LE(64),100000000n);
  assert.equal(bank.rows.get(String(bank.dropToken)).data.readBigUInt64LE(64),0n);
  await assert.rejects(preview('deliver'),/paid/i);
  t.mock.method(Date,'now',()=>1000*(bank.record.manifest.expiresAt+1));
  assert.deepEqual(await reopen(),proof);
  assert.equal(signer(retained),bank.record.authority);
  assert.deepEqual(await preview('close'),bank.preparation('close').request);
});

test('partial community delivery only prepares the remaining published recipient and refuses expired unpaid work',async t=>{
  const {previewCommunityPreparation}=await import('../server/custody-community-preparation.mjs');
  const base=custodyNativeCommunityFixture(),snapshot=structuredClone(base.record.snapshot);
  snapshot.accounts[0].balance='600';
  snapshot.accounts.push({wallet:String(base.creator.publicKey),balance:'400'});
  const bank=custodyNativeCommunityFixture({capturedSnapshot:snapshot});
  // The single-recipient fixture encodes one leaf in its account helpers.
  // Model the second leaf and the first payment in the same synthetic bank.
  land(bank,'approve');
  bank.rows.get(String(bank.approval)).data.writeUInt32LE(2,288);
  const opening=await previewCommunityPreparation(previewOptions(bank,'open'));
  land(bank,'open',opening);
  const drop=bank.rows.get(String(bank.drop)).data,vault=bank.rows.get(String(bank.dropToken)).data;
  drop.writeUInt32LE(2,344);
  drop.writeBigUInt64LE(60n,320);
  vault.writeBigUInt64LE(40n,64);
  bank.rows.set(String(bank.payment),{owner:bank.program,lamports:bank.rent(92),executable:false,data:Buffer.alloc(92)});
  const remaining=()=>previewCommunityPreparation(previewOptions(bank,'deliver',String(bank.creator.publicKey)));
  await assert.rejects(previewCommunityPreparation(previewOptions(bank,'deliver')),/paid/i);
  const request=await remaining();
  assert.equal(request.adapter.input.leaf.amount,'40');
  assert.deepEqual(request.receivingWallets,[String(bank.creator.publicKey)]);
  assert.equal((await quote(bank,request)).quote.maximumAuthorityDebitLamports,String(5000+bank.rent(92)+bank.rent(165)));
  vault.writeBigUInt64LE(39n,64);
  await assert.rejects(remaining());
  vault.writeBigUInt64LE(40n,64);
  t.mock.method(Date,'now',()=>1000*bank.record.manifest.expiresAt);
  await assert.rejects(remaining(),/expired/i);
  const close=await previewCommunityPreparation(previewOptions(bank,'close'));
  assert.equal((await quote(bank,close)).source.communityBefore.closeIntent.unclaimedBaseUnits,'40');
});
test('opening projection after interruption keeps the archived identity and refuses an unrelated terminal, wire or prior opening',async()=>{
  const bank=custodyNativeCommunityFixture();
  bank.record.openingSignature=null;
  land(bank,'approve');
  const record=structuredClone(bank.record),request=bank.preparation('open').request;
  const facts=await quote(bank,request),messageHash=decodeCustodyWire(request.transactionBase64).messageHash;
  const original=land(bank,'open',request);
  const native=await verifyCustodyCommunityTerminal({context:{connection:bank.connection},descriptor:{
    request,quote:{quote:facts.quote,nativeSource:facts.source},original,messageHash}});
  assert.equal(native?.outcome,'succeeded');
  const {communityOpeningReceipt,publishCustodyCommunityOpening}=await import('../server/custody-community-preparation.mjs');
  const {custodyHash}=await import('../server/custody-native-costs.mjs');
  const {communityCloseRecordIdentity}=await import('../server/community-close-proof.mjs');
  const reservationId='a'.repeat(64),requestHash=custodyHash(request),wireHash=decodeCustodyWire(original.transactionBase64).wireHash;
  const archivedQuote={activeGeneration:true,requestHash,messageHash,nativeSource:{...facts.source,savedIdentity:communityCloseRecordIdentity(record)}};
  const row={request,requestHash,reservationId,messageHash,quote:archivedQuote,original:{...original,messageHash,wireHash},
    terminal:{...native,signature:original.signature,phase:'open',generationId:request.generationId,reservationId,
      intentHash:request.intentHash,quoteHash:custodyHash(archivedQuote),messageHash,wireHash}};
  const reopen=(input,saved=record)=>communityOpeningReceipt({row:JSON.parse(JSON.stringify(input)),record:saved});
  assert.deepEqual(reopen(row),{mint:record.mint,signature:original.signature});
  land(bank,'deliver');
  assert.deepEqual(reopen(row,bank.record),reopen(row));
  assert.equal(record.openingSignature,null);
  for(const mutate of [r=>{r.terminal.outcome='failed';},r=>{r.terminal.nativeEvidence.totalBaseUnits='1';},
    r=>{r.original.transactionBase64=request.transactionBase64;},r=>{r.terminal.signature=record.fundingSignature;},
    r=>{r.terminal.messageHash='0'.repeat(64);},r=>{r.terminal.reservationId='0'.repeat(64);}]){
    const changed=structuredClone(row);
    mutate(changed);
    assert.throws(()=>reopen(changed));
  }
  assert.throws(()=>reopen(row,{...record,openingSignature:record.fundingSignature}));
  assert.throws(()=>reopen(row,{...record,reservedTokens:101}));
  await assert.rejects(publishCustodyCommunityOpening({store:{},generation:{},reservationId}),/actual private devnet generation/i);
});
test('selected community policy requires explicit delivery and a separate pinned approval role reference',async()=>{
  const {CONFIGURED_DEVNET_PROGRAM:program}=await import('../configured-devnet-program.js');
  const {requireCommunityCustodyPolicy}=await import('../server/custody-native-community-adapter.mjs');
  const {programId,programDataSha256,upgradeAuthority}=program;
  const bank=custodyNativeCommunityFixture(),deployment={programId,programDataSha256,authority:bank.record.authority};
  const env={FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED:'true'};
  const check=(kind,settings=env,target=deployment)=>requireCommunityCustodyPolicy({env:settings,deployment:target,kind});
  assert.throws(()=>check(kindOf.open,{}),/disabled/i);
  assert.throws(()=>check(kindOf.approve),/owner.*reference/i);
  assert.throws(()=>check(kindOf.approve,{...env,FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'relative'}),/reference/i);
  assert.throws(()=>check(kindOf.open,env,{...deployment,authority:upgradeAuthority}),/distinct/i);
  assert.throws(()=>check(kindOf.open,env,{...deployment,programDataSha256:'0'.repeat(64)}),/reviewed/i);
  assert.equal(check(kindOf.open),upgradeAuthority);
  // Only a public reference is checked. No file exists and no key is opened.
  assert.equal(check(kindOf.approve,{...env,FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'/nonexistent/qa-owner'}),upgradeAuthority);
});
