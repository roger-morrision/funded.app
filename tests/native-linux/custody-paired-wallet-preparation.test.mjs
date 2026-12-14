import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction,Keypair} from '@solana/web3.js';
import {custodyPairedWalletFixture} from '../helpers/custody-paired-wallet-fixture.mjs';
import * as factory from '../../server/postgres-store.mjs';
import {requireCustodyNativeQuote,custodyHash} from '../../server/custody-native-costs.mjs';
import pg from 'pg';
import {initializeDevnetGenerationCustodyResident,requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
const module=await import('../../server/custody-paired-wallet-preparation.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('actual retained creator paired intent freezes a wallet prompt and archives exact signed approval privately',async t=>{
 const f=await custodyPairedWalletFixture(t);assert.equal(typeof module.createCustodyPairedWalletPreparation,'function');
 const producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const result=await producer.prepare({intentId:f.intentId}),{preparation,capture}=result;
 assert.equal(preparation.kind,'paired-creator-funding');assert.deepEqual(preparation.walletSigners,[f.paired.intent.wallet]);assert.equal(preparation.financialAdmission,false);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n,1);
 assert(!JSON.stringify(preparation).includes('secretKey'));assert.deepEqual(capture,{});
 const tx=Transaction.from(Buffer.from(preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 const saved=await producer.submitWallet({capture,walletTransactionBase64});assert.equal(saved.status,'wallet-archived');assert.equal(saved.financialAdmission,false);
 const retained=await factory.requireOwnedCustodyPreparationRepository(f.store).read({preparationId:preparation.preparationId});assert.equal(retained.partials.length,1);assert.equal(retained.partials[0].publicKey,f.paired.intent.wallet);assert.equal(retained.partials[0].walletTransactionBase64,walletTransactionBase64);
 await assert.rejects(f.app.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'"),/permission/i);
 const resolved=await producer.resolveForReservation({capture}),facts=requireCustodyNativeQuote(resolved.quote,{store:f.store,requestHash:custodyHash(resolved.request)});assert.equal(facts.walletContributions.length,1);assert.equal(facts.walletContributions[0].publicKey,f.paired.intent.wallet);assert.equal(facts.financialAdmission,false);
 assert.equal((await f.control.query('SELECT count(*)::int AS n FROM funded_private.custody_reservations')).rows[0].n,0);
 const again=await producer.prepare({intentId:f.intentId});assert.equal(again.preparation.preparationId,preparation.preparationId);assert.equal(again.preparation.unsignedTransactionBase64,preparation.unsignedTransactionBase64);
});

test('wallet capture rejects copied handles, changed messages and custody signatures before archive',async t=>{
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const {capture,preparation}=await producer.prepare({intentId:f.intentId}),unsigned=preparation.unsignedTransactionBase64;
 const cases=[()=>{const tx=Transaction.from(Buffer.from(unsigned,'base64'));tx.recentBlockhash=String(Keypair.fromSeed(new Uint8Array(32).fill(99)).publicKey);tx.partialSign(f.paired.keys.wallet);return tx;},()=>{const tx=Transaction.from(Buffer.from(unsigned,'base64'));tx.partialSign(f.paired.keys.wallet,f.authority);return tx;}];
 for(const make of cases)await assert.rejects(producer.submitWallet({capture,walletTransactionBase64:make().serialize({requireAllSignatures:false}).toString('base64')}));
 const tx=Transaction.from(Buffer.from(unsigned,'base64'));tx.partialSign(f.paired.keys.wallet);await assert.rejects(producer.submitWallet({capture:{...capture},walletTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')}),/actual private/i);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows[0].n,0);
});

test('captured late wallet approval archives before failed freshness and remains original-only after stop',async t=>{
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const {capture,preparation}=await producer.prepare({intentId:f.intentId}),tx=Transaction.from(Buffer.from(preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);const encoded=tx.serialize({requireAllSignatures:false}).toString('base64');
 producer.stop();f.connection.getGenesisHash=async()=>{const rows=(await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows;assert.equal(rows[0].n,1,'Capture must archive before freshness dependency.');throw Error('Late native eligibility unavailable.');};
 const result=await producer.submitWallet({capture,walletTransactionBase64:encoded});assert.equal(result.status,'recovery-only');assert.equal(result.originalOnly,true);
 const retained=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows;assert.equal(retained.length,1);assert.equal(retained[0].payload.walletTransactionBase64,encoded);
 await assert.rejects(producer.prepare({intentId:f.intentId}),/stopped/i);
});

test('foreign or missing retained paired intent and changed native backing never create a wallet prompt',async t=>{
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 assert.throws(()=>module.createCustodyPairedWalletPreparation({custodyResident:f.appGeneration}),/actual private/i);
 await assert.rejects(producer.prepare({intentId:'0'.repeat(64)}),/actual retained/i);
 await assert.rejects(producer.prepare({intentId:f.intentId,request:f.paired.intent}),/exact/i);
 f.paired.mutate('source');await assert.rejects(producer.prepare({intentId:f.intentId}),/actual native.*source/i);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n,0);
});

test('concurrent prompts and duplicate wallet replies preserve one retained economic original',async t=>{
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const results=await Promise.all(Array.from({length:3},()=>producer.prepare({intentId:f.intentId})));assert.equal(new Set(results.map(r=>r.preparation.preparationId)).size,1);
 const {capture,preparation}=results[0],tx=Transaction.from(Buffer.from(preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 await Promise.all(results.map(r=>producer.submitWallet({capture:r.capture,walletTransactionBase64})));
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n,1);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows[0].n,1);
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});
 const late=await producer.submitWallet({capture,walletTransactionBase64});assert.equal(late.originalOnly,true);
 await assert.rejects(producer.resolveForReservation({capture}),/lifetime/i);
});

test('lost wallet archive COMMIT acknowledgement retains exact approval for a fresh actual owner',async t=>{
 const query=pg.Client.prototype.query,walletWrites=new WeakSet();let lose=false;
 t.mock.method(pg.Client.prototype,'query',function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(/^BEGIN/.test(sql||''))walletWrites.delete(this);if(sql?.startsWith('INSERT INTO funded_private.sealed_entities')&&args[1]?.[0]==='custodyWalletPartials')walletWrites.add(this);const result=query.apply(this,args);if(sql==='COMMIT'&&walletWrites.has(this)&&lose){lose=false;return Promise.resolve(result).then(()=>{throw Error('Synthetic wallet archive COMMIT acknowledgement lost.');});}return result;});
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 const {capture,preparation}=await producer.prepare({intentId:f.intentId}),tx=Transaction.from(Buffer.from(preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 lose=true;await assert.rejects(producer.submitWallet({capture,walletTransactionBase64}),/acknowledgement lost/i);
 const retained=(await f.control.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials'")).rows;assert.equal(retained.length,1);assert.equal(retained[0].payload.walletTransactionBase64,walletTransactionBase64);
 const owner=await initializeDevnetGenerationCustodyResident({resident:f.resident}),actual=requireDevnetGenerationCustodyResident(owner);f.trackStore(actual.store);const reopened=module.createCustodyPairedWalletPreparation({custodyResident:owner});t.after(async()=>{reopened.stop();await reopened.drain();});
 const recovered=await reopened.prepare({intentId:f.intentId});assert.equal(recovered.preparation.preparationId,preparation.preparationId);
 const resolved=await reopened.resolveForReservation({capture:recovered.capture});assert.equal(resolved.request.transactionBase64,walletTransactionBase64);assert(resolved.quote);
});

test('wallet preparation drain joins a captured archive COMMIT that began before stop',async t=>{
 const query=pg.Client.prototype.query,walletWrites=new WeakSet(),entered=Promise.withResolvers(),release=Promise.withResolvers();let hold=false;
 t.mock.method(pg.Client.prototype,'query',function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(/^BEGIN/.test(sql||''))walletWrites.delete(this);if(sql?.startsWith('INSERT INTO funded_private.sealed_entities')&&args[1]?.[0]==='custodyWalletPartials')walletWrites.add(this);const result=query.apply(this,args);if(sql==='COMMIT'&&walletWrites.has(this)&&hold){hold=false;return Promise.resolve(result).then(async ack=>{entered.resolve();await release.promise;return ack;});}return result;});
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{release.resolve();producer.stop();await producer.drain();});
 const {capture,preparation}=await producer.prepare({intentId:f.intentId}),tx=Transaction.from(Buffer.from(preparation.unsignedTransactionBase64,'base64'));tx.partialSign(f.paired.keys.wallet);
 hold=true;const pending=producer.submitWallet({capture,walletTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')});await entered.promise;producer.stop();let drained=false;const draining=producer.drain().then(()=>drained=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(drained,false);release.resolve();assert.equal((await pending).originalOnly,true);await draining;assert.equal(drained,true);
});

test('eligibility lost during unsigned preparation COMMIT returns retained recovery without a wallet prompt',async t=>{
 const query=pg.Client.prototype.query,preparations=new WeakSet();let onCommit=null;
 t.mock.method(pg.Client.prototype,'query',function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.text;if(/^BEGIN/.test(sql||''))preparations.delete(this);if(sql?.startsWith('INSERT INTO funded_private.sealed_entities')&&args[1]?.[0]==='custodyPreparations')preparations.add(this);const result=query.apply(this,args);return sql==='COMMIT'&&preparations.has(this)?Promise.resolve(result).then(ack=>{onCommit?.();return ack;}):result;});
 const f=await custodyPairedWalletFixture(t),producer=module.createCustodyPairedWalletPreparation({custodyResident:f.custodyOwner});t.after(async()=>{producer.stop();await producer.drain();});
 onCommit=()=>{f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:false});};
 const result=await producer.prepare({intentId:f.intentId});assert.equal(result.preparation.status,'recovery-only');assert.equal(result.preparation.originalOnly,true);assert.equal(result.preparation.unsignedTransactionBase64,undefined);assert(result.capture);
 assert.equal((await f.control.query("SELECT count(*)::int AS n FROM funded_private.sealed_entities WHERE bucket='custodyPreparations'")).rows[0].n,1);
});
