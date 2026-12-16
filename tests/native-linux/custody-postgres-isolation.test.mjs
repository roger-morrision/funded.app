import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {devnetIsolationFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {assertDevnetPostgresIsolation} from '../../server/postgres/isolation.mjs';
import {createCustodyHistoryReader,requireCustodyHistoryRecord} from '../../server/postgres/custody-history.mjs';
import {createCustodyReservationRepository} from '../../server/postgres/custody-reservations.mjs';
import {createPairedClaimRepository} from '../../server/postgres/paired-claims.mjs';
import {createPostgresStore,requireOwnedCustodyHistoryReader,requireOwnedCustodyReservationRepository,requireOwnedPairedClaimRepository} from '../../server/postgres-store.mjs';
import {canonicalGenerationJSON,devnetGenerationConfigurationDigest,loadDevnetGenerationPolicy} from '../../server/devnet-generation-policy.mjs';
import {ownProcessStore} from '../../server/process-store-ownership.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
async function retained(f){
 const signer=Keypair.fromSeed(new Uint8Array(32).fill(31)),destination=Keypair.fromSeed(new Uint8Array(32).fill(32)).publicKey,authority=String(signer.publicKey),transaction=new Transaction({feePayer:signer.publicKey,recentBlockhash:String(destination)}).add(SystemProgram.transfer({fromPubkey:signer.publicKey,toPubkey:destination,lamports:1}));transaction.sign(signer);
 const wire=transaction.serialize(),message=transaction.serializeMessage(),reservationId=hash(message),signature=bs58.encode(transaction.signature),generationId=f.policy.generation.generationId,genesisHash=f.policy.generation.genesisHash;
 const request={authority,generationId,genesisHash,family:'paired',intentId:'a'.repeat(64),intentHash:'a'.repeat(64),phase:'funding',resourceKey:'native:test'},original={transactionBase64:wire.toString('base64'),signature,wireHash:hash(wire)},payload={version:1,reservationId,request,requestHash:'b'.repeat(64),economicHash:'c'.repeat(64),messageHash:hash(message),messageBase64:message.toString('base64'),requiredSigners:[authority],walletContributions:[],quote:{policy:{}},maximumAuthorityDebitLamports:'5001',reservedAt:1,signing:{startedAt:1},signerInvocations:[{publicKey:authority,messageHash:hash(message),startedAt:1}],contributions:[{publicKey:authority,transactionBase64:wire.toString('base64')}],aliases:[],original,revision:1};
 await f.writer.query('INSERT INTO funded_private.custody_reservations(reservation_id,genesis_hash,authority,generation_id,family,message_hash,maximum_authority_debit,reserved_at_ms,revision,payload) VALUES($1,$2,$3,$4,$5,$6,$7,1,1,$8)',[reservationId,genesisHash,authority,generationId,request.family,payload.messageHash,'5001',JSON.stringify(payload)]);
 return{scope:{reservationId,genesisHash,authority,generationId},payload,original,wire};
}
function reader(f,assertIsolation=client=>assertDevnetPostgresIsolation(client,{policy:f.policy,component:'app'})){
 return createCustodyHistoryReader({pool:f.app,ensureReady:async()=>{},assertOwned(){},assertIsolation});
}
test('actual app history cannot reconstruct an archived unsent authority wire and exposes signature only after a transport attempt',async t=>{
 const f=await devnetIsolationFixture(t),s=await retained(f),history=reader(f);
 const {authority,generationId,genesisHash}=s.scope;
 const lookup={authority,generationId,genesisHash,intentHashes:[s.payload.request.intentHash]};
 assert.deepEqual(await history.collectionOriginals(lookup),new Map());
 await assert.rejects(history.collectionOriginals({...lookup,intentHashes:Array.from({length:129},(_,i)=>hash(String(i)))}));
 await assert.rejects(history.collectionOriginals({...lookup,intentHashes:[...lookup.intentHashes,...lookup.intentHashes]}));
 const first=await history.read(s.scope);assert.equal(first.record.signature,null);assert.equal(first.record.originalArchived,true);assert.deepEqual(first.record.contributionSignerPublicKeys,[s.scope.authority]);assert(!JSON.stringify(first.record).includes(s.original.transactionBase64));assert(!JSON.stringify(first.record).includes(s.original.signature));assert.throws(()=>requireCustodyHistoryRecord(first.reference,{store:{read:()=>f.app.query('SELECT * FROM funded_private.custody_history')}}),/actual owned/i);
 await f.writer.query("UPDATE funded_private.custody_reservations SET revision=2,payload=jsonb_set(jsonb_set(payload,'{revision}','2'),'{transport}',$2::jsonb) WHERE reservation_id=$1",[s.scope.reservationId,JSON.stringify({status:'reserved',messageHash:s.payload.messageHash,wireHash:s.original.wireHash,signature:s.original.signature,reservedAt:2})]);assert.equal((await history.read(s.scope)).record.signature,null);
 await f.writer.query("UPDATE funded_private.custody_reservations SET revision=3,payload=jsonb_set(jsonb_set(payload,'{revision}','3'),'{transport,status}','\"uncertain\"') WHERE reservation_id=$1",[s.scope.reservationId]);assert.equal((await history.read(s.scope)).record.signature,s.original.signature);assert.equal((await f.writer.query('SELECT payload FROM funded_private.custody_reservations')).rows[0].payload.original.transactionBase64,s.original.transactionBase64);
 assert.deepEqual(await history.collectionOriginals(lookup),new Map(),'An uncertain paired send must never appear as a keeper collection.');
});
test('actual app SQL cannot read contributions mutate holds or adopt writer ownership through public aliases',async t=>{
 const f=await devnetIsolationFixture(t);await retained(f);
 const attempts=['SELECT payload FROM funded_private.custody_reservations',"SELECT payload#>'{contributions}' FROM funded_private.custody_reservations",'SELECT * FROM funded_private.paired_claim_journal','SELECT * FROM funded_private.custody_reservation_aliases','INSERT INTO funded_private.custody_reservations SELECT * FROM funded_private.custody_reservations','UPDATE funded_private.custody_reservations SET payload=\'{}\'','DELETE FROM funded_private.custody_reservations','TRUNCATE funded_private.custody_reservations CASCADE','SET ROLE isolation_writer','SET SESSION AUTHORIZATION isolation_writer','GRANT isolation_writer TO isolation_app','ALTER TABLE funded_private.custody_reservations DISABLE TRIGGER ALL','CREATE TABLE funded_private.custody_reservations_shadow(id int)','CREATE TEMP TABLE custody_reservations(id int)','GRANT UPDATE ON funded_private.custody_reservations TO isolation_app'];
 for(const sql of attempts)await assert.rejects(f.app.query(sql),/permission|role|owner/i);assert.equal((await f.writer.query('SELECT count(*)::int AS n FROM funded_private.custody_reservations')).rows[0].n,1);
});
test('actual writer cannot erase original bytes invocations aliases or native history through direct SQL',async t=>{
 const f=await devnetIsolationFixture(t),s=await retained(f),id=s.scope.reservationId;
 await f.writer.query('INSERT INTO funded_private.custody_reservation_aliases VALUES($1,$2,$3,$4,$5)',[s.scope.genesisHash,s.scope.authority,'permanent-original',id,JSON.stringify({reservationId:id})]);
 for(const field of ['original','signerInvocations','contributions','signing'])await assert.rejects(f.writer.query('UPDATE funded_private.custody_reservations SET revision=2,payload=jsonb_set(payload-$2,\'{revision}\',\'2\') WHERE reservation_id=$1',[id,field]),/immutable|append|original|identity/i);
 for(const sql of ['DELETE FROM funded_private.custody_reservations','TRUNCATE funded_private.custody_reservations CASCADE','DELETE FROM funded_private.custody_reservation_aliases','UPDATE funded_private.custody_reservation_aliases SET payload=\'{}\'','ALTER TABLE funded_private.custody_reservations DISABLE TRIGGER ALL','DROP TABLE funded_private.custody_reservations CASCADE'])await assert.rejects(f.writer.query(sql),/permission|owner/i);
 const saved=(await f.writer.query('SELECT payload FROM funded_private.custody_reservations')).rows[0].payload;assert.equal(saved.original.transactionBase64,s.original.transactionBase64);assert.equal(hash(Buffer.from(saved.original.transactionBase64,'base64')),s.original.wireHash);assert.deepEqual(saved.signerInvocations,s.payload.signerInvocations);
});
test('actual isolated history and writer repository deny fresh or precommit privilege drift',async t=>{
 const f=await devnetIsolationFixture(t),s=await retained(f);let checked=0;
 const history=reader(f,async client=>{if(++checked===2)await f.control.query('GRANT SELECT(payload) ON funded_private.custody_reservations TO isolation_app');return assertDevnetPostgresIsolation(client,{policy:f.policy,component:'app'});});await assert.rejects(history.read(s.scope),/column grants|column/i);await f.control.query('REVOKE SELECT(payload) ON funded_private.custody_reservations FROM isolation_app');
 let poisoned=false;const repository=createCustodyReservationRepository({pool:f.writer,ensureReady:async()=>{},assertOwned(){},onPoison(){poisoned=true;},assertIsolation:client=>assertDevnetPostgresIsolation(client,{policy:f.policy,component:'custody'})});
 await f.control.query('GRANT UPDATE ON funded_private.custody_reservations TO isolation_app');await assert.rejects(repository.read(s.scope),/Unexpected app UPDATE/);assert.equal(poisoned,true);await f.control.query('REVOKE UPDATE ON funded_private.custody_reservations FROM isolation_app');await assert.rejects(repository.read(s.scope),/uncertain/);
});
test('actual paired private repository uses the isolated writer namespace and seals on precommit role drift',async t=>{
 const f=await devnetIsolationFixture(t);let checked=0,poisoned=false;
 const repository=createPairedClaimRepository({pool:f.writer,ensureReady:async()=>{},assertOwned(){},onPoison(){poisoned=true;},assertIsolation:async client=>{if(++checked===4)await f.control.query('GRANT UPDATE ON funded_private.paired_claim_journal TO isolation_app');return assertDevnetPostgresIsolation(client,{policy:f.policy,component:'custody'});}}),scope={generationId:f.policy.generation.generationId,intentId:'a'.repeat(64)};
 assert.equal(await repository.read(scope),null);assert.equal(checked,2);await assert.rejects(repository.read(scope),/Unexpected app UPDATE/);assert.equal(poisoned,true);await f.control.query('REVOKE UPDATE ON funded_private.paired_claim_journal FROM isolation_app');await assert.rejects(repository.read(scope),/uncertain/);
});
test('actual factory app history permits readonly official aliases while copies forwarding stores and writer promotion remain denied',async t=>{
 const f=await devnetIsolationFixture(t),s=await retained(f),url='postgresql://isolation_app@localhost/funded_generation_isolation_test?host=%2Ftmp%2Fpgsocket',env={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_BUILD_ID:f.policy.runtimeRelease.build,DATABASE_URL:url,FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json'},raw=structuredClone(f.policy);raw.runtimeRelease.databaseUrlSha256=hash(Buffer.from(url));raw.runtimeRelease.configurationSha256=devnetGenerationConfigurationDigest(env);const bytes=canonicalGenerationJSON(raw)+'\n';await writeFile(join(f.directory,'policy.json'),bytes);env.FUNDED_DEVNET_GENERATION_POLICY_SHA256=hash(Buffer.from(bytes));const policy=await loadDevnetGenerationPolicy({env}),store=createPostgresStore(url,{policy,env});t.after(()=>store.close());await store.health();
 const actual=requireOwnedCustodyHistoryReader(store),alias=ownProcessStore(store);assert.equal(requireOwnedCustodyHistoryReader(alias),actual);const {record,reference}=await actual.read(s.scope);record.intentHash='f'.repeat(64);record.requiredSignerPublicKeys.push(s.scope.authority);const saved=requireCustodyHistoryRecord(reference,{store:alias,intentHash:s.payload.request.intentHash});assert.equal(saved.intentHash,s.payload.request.intentHash);assert.equal(saved.requiredSignerPublicKeys.length,1);saved.intentHash='e'.repeat(64);assert.equal(requireCustodyHistoryRecord(reference,{store}).intentHash,s.payload.request.intentHash);
 for(const facade of [{...store},{read:(...args)=>store.read(...args),update:(...args)=>store.update(...args)}]){assert.throws(()=>requireOwnedCustodyHistoryReader(facade),/actual|owned/i);assert.throws(()=>requireCustodyHistoryRecord(reference,{store:facade}),/actual|owned/i);}assert.throws(()=>requireCustodyHistoryRecord({...reference},{store}),/actual|owned/i);for(const target of [store,alias]){assert.throws(()=>requireOwnedCustodyReservationRepository(target),/isolated primary custody writer/i);assert.throws(()=>requireOwnedPairedClaimRepository(target),/isolated primary custody writer/i);}
});
