// Synthetic cryptography/context with REAL isolated owned PostgreSQL. No live keys/RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import pg from 'pg';
import bs58 from 'bs58';
import {VersionedTransaction,Keypair} from '@solana/web3.js';
import {preparationFixture,loadLaunch,digest} from '../security/mainnet-launch-standard-fixture.mjs';
import {migrate,createLedgerRepository} from '../../server/postgres/ledger.mjs';
import {createAssetsRepository} from '../../server/postgres/assets.mjs';
import {processLifecycle} from '../../server/process-lifecycle.mjs';

assert.equal(process.platform,'linux');
assert.equal(process.env.MAINNET_LAUNCH_TEST_DB_GO,'disposable-network-none-unix');
const URL='postgresql://postgres@localhost/funded_launch_test?host=%2Ftmp%2Fpgsocket';
const control=new pg.Pool({connectionString:URL,max:2,connectionTimeoutMillis:3000});
const ledger=createLedgerRepository({pool:control,ensureReady:async()=>{}}),assets=createAssetsRepository({pool:control,ensureReady:async()=>{}});
let afterCommit=null,lostAck=false;
const wrapped=new WeakSet();
function wrap(client){
 if(!client||wrapped.has(client))return client;
 wrapped.add(client);const query=client.query.bind(client);let write=false;
 client.query=(...q)=>{if(/^BEGIN\b/.test(q[0]))write=q[0]==='BEGIN';const result=query(...q);
  return q[0]==='COMMIT'&&!q.some(v=>typeof v==='function')?Promise.resolve(result).then(value=>{
   if(write&&afterCommit){const fn=afterCommit;afterCommit=null;fn();}
   if(write&&lostAck){lostAck=false;throw Error('SYNTHETIC LOST ACK AFTER REAL COMMIT');}
   return value;
  }):result;
 };return client;
}
class TestPool extends pg.Pool{connect(callback){return typeof callback==='function'?super.connect((e,c,r)=>callback(e,wrap(c),r)):super.connect().then(wrap);}}
globalThis.__launchPgTestPool={Pool:TestPool};
const originalTrace=Error.prepareStackTrace;
test.before(async()=>{
 Error.prepareStackTrace=(e,frames)=>e.name+': '+e.message+'\n'+frames.slice(0,6).map(f=>' at '+f.getFunctionName()+' '+(String(f.getFileName()).startsWith('data:')?'fixture-module':f.getFileName())+':'+f.getLineNumber()).join('\n');
 assert.equal((await control.query('SELECT current_database() AS name')).rows[0].name,'funded_launch_test');await migrate(control);
});
test.after(async()=>{delete globalThis.__launchPgTestPool;Error.prepareStackTrace=originalTrace;await control.end();});
const decode=wire=>VersionedTransaction.deserialize(Buffer.from(wire,'base64'));
const encode=tx=>Buffer.from(tx.serialize()).toString('base64');
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const wireHash=wire=>createHash('sha256').update(Buffer.from(wire,'base64')).digest('hex');
const row=async f=>(await f.store.read()).mainnetLaunchIntents[f.request.mint];
function request(f,wire,expected=wireHash(f.prepared.unsignedTransactionBase64)){
 return{mint:f.request.mint,intentHash:f.prepared.intentHash,proposalHash:f.prepared.proposalHash,expectedTransactionHash:expected,transactionBase64:wire};
}
function contribute(wire,...seeds){const tx=decode(wire);tx.sign(seeds.map(key));return encode(tx);}
async function fixture(t,{existingVault=false}={}){
 afterCommit=null;lostAck=false;
 const f=await preparationFixture(t);await control.query('TRUNCATE state_entities,launches,devnet_metadata,creator_directory');
 await ledger.update(s=>Object.assign(s,f.state));await assets.writeMetadata(f.metadata,Buffer.from('synthetic public image'),'image/png');
 f.pg=await loadLaunch('server/mainnet-launch-postgres.mjs',f.release);
 f.store=f.pg.createMainnetLaunchPostgresStore({databaseUrl:URL,deployment:f.deployment,env:f.env});f.options.store=f.store;t.after(()=>f.store.close());
 f.existingVault=existingVault;
 const prep=await loadLaunch('server/mainnet-launch-preparation.mjs',f.release);f.prepared=await prep.prepareMainnetLaunch(f.options);await prep.savePreparedMainnetLaunch({...f.options,prepared:f.prepared});
 f.handoff=(await loadLaunch('server/mainnet-launch-handoff.mjs',f.release)).handoffMainnetLaunchSignatures;
 return f;
}
async function reopen(t,f){await f.store.close();f.store=f.pg.createMainnetLaunchPostgresStore({databaseUrl:URL,deployment:f.deployment,env:f.env});f.options.store=f.store;t.after(()=>f.store.close());}

test('cumulative creator mint operator handoffs persist exact wire and revision across real PG restart',async t=>{
 const f=await fixture(t);let current=f.prepared.unsignedTransactionBase64,expected=wireHash(current);
 for(const [index,seed] of [71,72,53].entries()){
  current=contribute(current,seed);const ack=await f.handoff({...f.options,request:request(f,current,expected)});
  assert.equal(ack.transactionBase64,current);assert.equal(ack.transactionHash,wireHash(current));assert.equal(ack.revision,index+1);
  assert.equal(ack.cryptographicallyComplete,index===2);assert.equal(ack.handoffAcknowledged,true);
  for(const flag of ['signingEnabled','financialAdmission','transportAllowed','activationAuthorized'])assert.equal(ack[flag],false);
  assert.equal((await row(f)).signatureHandoff.transactionBase64,current);await reopen(t,f);expected=wireHash(current);
 }
 assert.equal(current,contribute(f.prepared.unsignedTransactionBase64,71,72,53));
 assert.equal((await row(f)).transactionBase64,undefined);
 assert.equal((await row(f)).proposal.unsignedTransactionBase64,f.prepared.unsignedTransactionBase64);
});

test('stale hash concurrent wallet contributions cannot overwrite the winning original signature',async t=>{
 const f=await fixture(t),unsigned=f.prepared.unsignedTransactionBase64,a=contribute(unsigned,71),b=contribute(unsigned,72);
 const result=await Promise.allSettled([f.handoff({...f.options,request:request(f,a)}),f.handoff({...f.options,request:request(f,b)})]);
 assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
 const winner=(await row(f)).signatureHandoff;assert([a,b].includes(winner.transactionBase64));assert.equal(winner.revision,1);
 await assert.rejects(f.handoff({...f.options,request:request(f,contribute(winner.transactionBase64,53))}),/stale|previous|hash/i);
 assert.deepEqual((await row(f)).signatureHandoff,winner);
});

test('removal replacement replay changed messages and noncanonical wallet wires leave cumulative state unchanged',async t=>{
 const f=await fixture(t),unsigned=f.prepared.unsignedTransactionBase64,first=contribute(unsigned,71);
 await f.handoff({...f.options,request:request(f,first)});const saved=(await row(f)).signatureHandoff;
 const changed=decode(first);changed.message.recentBlockhash=String(key(99).publicKey);changed.sign([key(71),key(72)]);
 const corrupt=decode(contribute(first,72));corrupt.signatures[0][0]^=1;
 for(const wire of [contribute(unsigned,72),first,encode(changed),encode(corrupt),contribute(first,72)+'\n',Buffer.concat([Buffer.from(contribute(first,72),'base64'),Buffer.from([0])]).toString('base64'),Buffer.alloc(1233).toString('base64')]){
  await assert.rejects(f.handoff({...f.options,request:request(f,wire,saved.transactionHash)}));
  assert.deepEqual((await row(f)).signatureHandoff,saved);
 }
});

test('saved proposal identity hash admission semantic reconstruction and role mapping are mandatory',async t=>{
 for(const mutate of [p=>{p.proposalHash='a'.repeat(64);},p=>{p.intent.admissionHash='b'.repeat(64);},p=>{p.requiredSigners.reverse();},p=>{p.context.operator=String(key(98).publicKey);},p=>{p.terms.creator=String(key(97).publicKey);}]){
  const f=await fixture(t),p=structuredClone(f.prepared);mutate(p);
  if(p.proposalHash!=='a'.repeat(64)){const {proposalHash,...body}=p;p.proposalHash=digest(body);}
  // Corrupt stored JSON below the owned adapter to model damaged/misbound originals.
  await control.query("UPDATE state_entities SET payload=jsonb_set(payload,'{proposal}',$1::jsonb) WHERE bucket='communityExecutions' AND entity_key=$2",[JSON.stringify(p),f.pg.MAINNET_LAUNCH_PG_PREFIX+f.request.mint]);
  await assert.rejects(f.handoff({...f.options,request:{...request(f,contribute(f.prepared.unsignedTransactionBase64,71)),intentHash:p.intentHash,proposalHash:p.proposalHash}}));
  assert.equal((await row(f)).signatureHandoff,undefined);await f.store.close();
 }
});

test('expired or changed current identity blockhash height metadata quote and symbol lifetime refuse before durable handoff',async t=>{
 for(const mode of ['expired','genesis','program','blockhash','height','metadata','quote','lease']){
  const f=await fixture(t);if(mode==='expired')f.now+=30000;
  if(mode==='genesis')f.connection.getGenesisHash=async()=>String(key(99).publicKey);
  if(mode==='program')f.accounts[1].data[f.accounts[1].data.length-1]^=1;
  if(mode==='blockhash')f.connection.isBlockhashValid=async()=>({context:{slot:220},value:false});
  if(mode==='height')f.connection.getBlockHeight=async()=>399;
  if(mode==='metadata')await control.query("UPDATE devnet_metadata SET payload=jsonb_set(payload,'{name}','\"Changed\"') WHERE mint=$1",[f.request.mint]);
  if(mode==='quote')await ledger.update(s=>{s.launchServiceQuotes[f.request.serviceQuoteId].amountLamports='1000001';});
  if(mode==='lease')await ledger.update(s=>{s.launchSymbolReservations['mainnet-beta:UNSG'].expiresAt=f.now;});
  await assert.rejects(f.handoff({...f.options,request:request(f,contribute(f.prepared.unsignedTransactionBase64,71))}),mode);
  assert.equal((await row(f)).signatureHandoff,undefined);await f.store.close();
 }
});

test('expiry after actual handoff COMMIT refuses wallet acknowledgement while retaining committed original',async t=>{
 const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71);afterCommit=()=>{f.now+=30000;};
 await assert.rejects(f.handoff({...f.options,request:request(f,wire)}),/expir|fresh/i);
 await reopen(t,f);assert.equal((await row(f)).signatureHandoff.transactionBase64,wire);assert.equal((await row(f)).proposal.unsignedTransactionBase64,f.prepared.unsignedTransactionBase64);
});

test('lost real COMMIT acknowledgement poisons ownership and retains cumulative signature across reopen',async t=>{
 const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71);lostAck=true;
 await assert.rejects(f.handoff({...f.options,request:request(f,wire)}),/LOST ACK/);await assert.rejects(f.store.read(),/uncertain/i);
 await reopen(t,f);assert.equal((await row(f)).signatureHandoff.transactionBase64,wire);
 await assert.rejects(f.handoff({...f.options,request:request(f,contribute(wire,72))}),/stale|previous|hash/i);
 assert.equal((await row(f)).signatureHandoff.revision,1);
});

test('already archived or finalized originals refuse new handoffs without changing signed original bytes',async t=>{
 const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71,72,53),registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release);
 await registration.archiveSignedMainnetLaunch({...f.options,request:{mint:f.request.mint,intentHash:f.prepared.intentHash,proposalHash:f.prepared.proposalHash,transactionBase64:wire}});
 await assert.rejects(f.handoff({...f.options,request:request(f,wire)}),/original|archiv|prepared/i);
 assert.equal((await row(f)).transactionBase64,wire);assert.equal((await row(f)).signatureHandoff,undefined);
});

test('archiving during final freshness reads refuses an obsolete wallet handoff acknowledgement',async t=>{
 const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71),full=contribute(wire,72,53);
 const registration=await loadLaunch('server/mainnet-launch-registration.mjs',f.release),genesis=f.connection.getGenesisHash;let calls=0;
 f.connection.getGenesisHash=async()=>{
  if(++calls===2)await registration.archiveSignedMainnetLaunch({...f.options,request:{mint:f.request.mint,intentHash:f.prepared.intentHash,proposalHash:f.prepared.proposalHash,transactionBase64:full}});
  return genesis();
 };
 await assert.rejects(f.handoff({...f.options,request:request(f,wire)}),/original|archiv|prepared/i);
 assert.equal((await row(f)).signatureHandoff.transactionBase64,wire);assert.equal((await row(f)).transactionBase64,full);
});

test('owned adapter itself refuses deleting regressing or replacing saved cumulative handoffs',async t=>{
 for(const mutate of [r=>{delete r.signatureHandoff;},r=>{r.signatureHandoff.revision=2;},r=>{r.signatureHandoff.transactionHash='a'.repeat(64);},r=>{r.signatureHandoff.transactionBase64=contribute(r.proposal.unsignedTransactionBase64,72);r.signatureHandoff.transactionHash=wireHash(r.signatureHandoff.transactionBase64);r.signatureHandoff.revision=2;}]){
  const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71);await f.handoff({...f.options,request:request(f,wire)});const saved=(await row(f)).signatureHandoff;
  await assert.rejects(f.store.update(state=>{mutate(state.mainnetLaunchIntents[f.request.mint]);}));
  assert.deepEqual((await row(f)).signatureHandoff,saved);await f.store.close();
 }
});

test('existing verified vault requires only creator and mint signatures with no operator contribution',async t=>{
 const f=await fixture(t,{existingVault:true}),wire=contribute(f.prepared.unsignedTransactionBase64,71,72);
 assert.equal(decode(wire).signatures.length,2);
 const ack=await f.handoff({...f.options,request:request(f,wire)});
 assert.equal(ack.cryptographicallyComplete,true);assert.deepEqual(ack.missingSigners,[]);assert.equal(ack.revision,1);
 assert.equal((await row(f)).signatureHandoff.transactionBase64,wire);
});

test('a different valid creator signature cannot replace cumulative history in a later handoff or archive',async t=>{
 const f=await fixture(t),wire=contribute(f.prepared.unsignedTransactionBase64,71),tx=decode(contribute(wire,72,53)),signer=key(71),message=Buffer.from(tx.message.serialize());
 // Test-only alternative Ed25519 nonce r=1, checked by independent native crypto.
 const integer=bytes=>BigInt('0x'+Buffer.from(bytes).reverse().toString('hex')),little=n=>Buffer.from(n.toString(16).padStart(64,'0'),'hex').reverse();
 const expanded=createHash('sha512').update(signer.secretKey.subarray(0,32)).digest();expanded[0]&=248;expanded[31]&=63;expanded[31]|=64;
 const R=Buffer.from('58'+'66'.repeat(31),'hex'),h=integer(createHash('sha512').update(Buffer.concat([R,signer.publicKey.toBuffer(),message])).digest()),L=(1n<<252n)+27742317777372353535851937790883648493n;
 const alternative=Buffer.concat([R,little((1n+h*integer(expanded.subarray(0,32)))%L)]);
 assert(verify(null,message,createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),signer.publicKey.toBuffer()]),format:'der',type:'spki'}),alternative));
 assert.notDeepEqual(alternative,Buffer.from(tx.signatures[0]));tx.signatures[0]=alternative;const replacement=encode(tx);
 await f.handoff({...f.options,request:request(f,wire)});const saved=(await row(f)).signatureHandoff;
 await assert.rejects(f.handoff({...f.options,request:request(f,replacement,saved.transactionHash)}),/conflict/i);
 await assert.rejects(f.store.update(state=>{const r=state.mainnetLaunchIntents[f.request.mint];r.transactionBase64=replacement;r.signedWireSha256=wireHash(replacement);r.signature=bs58.encode(alternative);r.status='original-awaiting-finality';}),/conflict/i);
 assert.deepEqual((await row(f)).signatureHandoff,saved);assert.equal((await row(f)).transactionBase64,undefined);
});

test('complete direct handoff remains owned through drain and sealed admission refuses before dependency access',async t=>{
 const f=await fixture(t),entered=Promise.withResolvers(),released=Promise.withResolvers(),genesis=f.connection.getGenesisHash;
 let held=true;f.connection.getGenesisHash=async()=>{if(held){held=false;entered.resolve();await released.promise;}return genesis();};
 const pending=f.handoff({...f.options,request:request(f,contribute(f.prepared.unsignedTransactionBase64,71))});
 await entered.promise;
 try {
  assert(processLifecycle.stats().active>0,'Direct handoff must own the complete operation.');
  processLifecycle.sealRoots('operation');let drained=false;
  const drain=processLifecycle.drain('operation').then(()=>{drained=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(drained,false);
  released.resolve();await pending;await drain;assert.equal(drained,true);
  const deny=new Proxy({},{get(){assert.fail('Sealed handoff touched a dependency.');}});
  await assert.rejects(f.handoff({...f.options,store:deny,connection:deny,request:deny}),error=>error.code==='PROCESS_ADMISSION_CLOSED');
 } finally {released.resolve();await pending.catch(()=>{});}
});
