// Disposable network-none PG and synthetic bank only. The inserted row tests
// storage exclusivity; no quote authority, signer or send is exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {custodyLaunchBootstrapFixture} from '../helpers/custody-launch-bootstrap-fixture.mjs';
import {requireOwnedPairedLaunchQuoteRepository} from '../../server/postgres-store.mjs';
import {pairedLaunchQuoteEntityKey} from '../../server/postgres/paired-launch-quotes.mjs';
import {createCustodyLaunchWallet} from '../../server/custody-launch-wallet.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';

const bucket='launchPairedQuotes';
test('actual primary paired quote storage excludes app reads and shadows, generic writes, copied and closed owners',async t=>{
 const f=await devnetCustodyFixture(t);
 const owned=requireOwnedPairedLaunchQuoteRepository(f.writerStore);
 assert.equal(requireOwnedPairedLaunchQuoteRepository(f.writerStore),owned);
 assert.throws(()=>requireOwnedPairedLaunchQuoteRepository(f.appStore),/primary custody writer/);
 assert.throws(()=>requireOwnedPairedLaunchQuoteRepository({...f.writerStore}),/owned|actual/i);
 await assert.rejects(owned.read({}),/selector/i);
 const privateRow={id:'synthetic-opaque-original'};
 await f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'saved',JSON.stringify(privateRow)]);
 assert.deepEqual((await f.writerStore.read())[bucket].saved,privateRow);
 assert(!Object.hasOwn(await f.appStore.read(),bucket));
 assert.deepEqual((await f.app.query('SELECT * FROM funded_private.app_sealed_state WHERE bucket=$1',[bucket])).rows,[]);
 await assert.rejects(f.app.query('SELECT payload FROM funded_private.sealed_entities WHERE bucket=$1',[bucket]),e=>e.code==='42501');
 await assert.rejects(f.app.query('INSERT INTO public.state_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,'shadow','{}']),/funded_private_no_shadow/);
 await assert.rejects(f.writer.query('UPDATE funded_private.sealed_entities SET payload=$1::jsonb WHERE bucket=$2',['{}',bucket]),e=>e.code==='42501');
 await assert.rejects(f.writerStore.update(state=>{state[bucket].forged={amount:'1'};}),/fixed private producer/);
 await assert.rejects(f.appStore.update(state=>{state[bucket]={forged:{amount:'1'}};}),/sealed SQL authority/);
 await f.writerStore.close();
 assert.throws(()=>requireOwnedPairedLaunchQuoteRepository(f.writerStore),/closed|owned|uncertain/i);
});
test('actual protected wallet cannot prepare or retire a mint with a permanent paired quote and retains the ticker',async t=>{
 const f=await custodyLaunchBootstrapFixture(t,{agency:true});
 const wallet=createCustodyLaunchWallet({custodyResident:f.custodyOwner});
 t.after(async()=>{wallet.stop();await wallet.drain();});
 const {mint}=f.request;
 const key=pairedLaunchQuoteEntityKey(f.generation.publicDescriptor(),mint);
 const snapshot=async()=>{
  const state=await f.writerStore.read();
  return {aliases:state.custodyPreparationAliases,preparations:state.custodyPreparations,tickers:state.launchSymbolReservations};
 };
 const before=await snapshot();
 assert(Object.values(before.tickers).some(lease=>lease.mint===mint));
 await f.writer.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',
  [bucket,key,JSON.stringify({expiresAt:'2001-01-01T00:00:00.000Z'})]);
 const tx=decodeCustodyWire(f.request.transactionBase64).transaction;
 for(const sig of tx.signatures)sig.fill(0);
 const unsigned={...f.request,registration:structuredClone(f.registration),transactionBase64:Buffer.from(tx.serialize()).toString('base64')};
 await assert.rejects(wallet.prepare(unsigned),/original paired launch quote/i);
 await assert.rejects(wallet.cancelUnprepared({mint}),/original paired launch quote/i);
 assert.deepEqual(await snapshot(),before);
});
