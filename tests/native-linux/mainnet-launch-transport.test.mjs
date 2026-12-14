import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeLaunchDatabase} from '../helpers/mainnet-launch-native-fixture.mjs';
const {fixture, faults} = nativeLaunchDatabase(test);
const oldStack = Error.prepareStackTrace;
test.before(() => {Error.prepareStackTrace = (error, frames) => error.name + ': ' + error.message + '\n' + frames.slice(0, 5).map(frame => ' at ' + frame.getFunctionName() + ' ' + (String(frame.getFileName()).startsWith('data:') ? 'fixture-module' : frame.getFileName()) + ':' + frame.getLineNumber()).join('\n');});
test.after(() => {Error.prepareStackTrace = oldStack;});

test('exact original is durably archived and reserved before the single RPC send with retries disabled', async t => {
  const f = await fixture(t);
  f.connection.sendRawTransaction = async (wire, options) => {
    const row = (await f.store.read()).mainnetLaunchIntents[f.request.mint];
    assert.equal(row.transactionBase64, f.registration.transactionBase64);
    assert.equal(row.transport.status, 'reserved'); assert.equal(row.transport.signature, f.signature);
    assert.equal(Buffer.from(wire).toString('base64'), row.transactionBase64);
    assert.equal(options.maxRetries, 0); assert.equal(options.skipPreflight, false);
    assert.equal(options.minContextSlot, 220); f.sends.push({wire}); return f.signature;
  };
  const result = await f.transport.submitMainnetLaunch(f.transportOptions);
  assert.equal(result.status, 'submitted-original'); assert.equal(result.signature, f.signature);
  assert.equal(result.financialAcceptance, false); assert.equal(f.sends.length, 1);
  assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transport.status, 'submitted');
});

test('concurrent submissions and a reopened adapter cannot invoke another send for the same original', async t => {
  const f = await fixture(t);
  const results = await Promise.all([0,1,2].map(() => f.transport.submitMainnetLaunch(f.transportOptions)));
  assert.equal(f.sends.length, 1); assert.equal(results.filter(r => r.status === 'submitted-original').length, 1);
  await f.store.close(); const reopened = f.reopen(); t.after(() => reopened.close());
  const result = await f.transport.submitMainnetLaunch({...f.transportOptions, store: reopened});
  assert.equal(result.status, 'reconciliation-only'); assert.equal(f.sends.length, 1);
});

test('lost RPC acknowledgement retains uncertain original and all subsequent calls are reconciliation only', async t => {
  const f = await fixture(t);
  f.connection.sendRawTransaction = async () => {f.sends.push(1); throw Error('SYNTHETIC LOST RPC ACK');};
  const result = await f.transport.submitMainnetLaunch(f.transportOptions);
  assert.equal(result.status, 'reconciliation-only'); assert.equal(result.signature, f.signature);
  assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transport.status, 'uncertain');
  await f.store.close(); const reopened = f.reopen(); t.after(() => reopened.close());
  await f.transport.submitMainnetLaunch({...f.transportOptions, store: reopened}); assert.equal(f.sends.length, 1);
});

test('lost reservation COMMIT acknowledgement prevents send and remains consumed after actual PG reopen', async t => {
  const f = await fixture(t);
  const archive = await import('../security/mainnet-launch-standard-fixture.mjs').then(m => m.loadLaunch('server/mainnet-launch-registration.mjs', f.release));
  await archive.archiveSignedMainnetLaunch({...f.options, request: f.registration});
  f.afterReservationCommit(() => {throw Error('SYNTHETIC LOST RESERVATION COMMIT ACK');});
  await assert.rejects(f.transport.submitMainnetLaunch(f.transportOptions)); assert.equal(f.sends.length, 0);
  await f.store.close(); const reopened = f.reopen(); t.after(() => reopened.close());
  const row = (await reopened.read()).mainnetLaunchIntents[f.request.mint]; assert.equal(row.transport.status, 'reserved');
  const result = await f.transport.submitMainnetLaunch({...f.transportOptions, store: reopened});
  assert.equal(result.status, 'reconciliation-only'); assert.equal(f.sends.length, 0);
});

test('expiry after reservation commit retains the reservation and never invokes RPC transport', async t => {
  const f = await fixture(t);
  const {loadLaunch} = await import('../security/mainnet-launch-standard-fixture.mjs');
  await (await loadLaunch('server/mainnet-launch-registration.mjs', f.release)).archiveSignedMainnetLaunch({...f.options, request: f.registration});
  f.afterReservationCommit(() => {f.now += 31000;});
  await assert.rejects(f.transport.submitMainnetLaunch(f.transportOptions), /expir/i);
  assert.equal(f.sends.length, 0); assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transport.status, 'reserved');
});

test('changed network context lifetime fee simulation and known signature refuse before send reservation', async t => {
  for (const mode of ['genesis','expired','fee','blockhash','height','simulation','observed']) {
    const f = await fixture(t);
    if (mode === 'genesis') f.connection.getGenesisHash = async () => 'wrong-network';
    if (mode === 'expired') f.now += 31000;
    if (mode === 'fee') f.connection.getFeeForMessage = async () => ({context: {slot: 220}, value: 15001});
    if (mode === 'blockhash') f.connection.isBlockhashValid = async () => ({context: {slot: 220}, value: false});
    if (mode === 'height') f.connection.getBlockHeight = async () => 401;
    if (mode === 'simulation') f.connection.simulateTransaction = async () => ({context: {slot: 220}, value: {err: 'simulation-failed'}});
    if (mode === 'observed') f.connection.getSignatureStatuses = async () => ({context: {slot: 220}, value: [{slot: 220, confirmationStatus: 'confirmed', err: null}]});
    if (mode === 'observed') assert.equal((await f.transport.submitMainnetLaunch(f.transportOptions)).status, 'reconciliation-only');
    else await assert.rejects(f.transport.submitMainnetLaunch(f.transportOptions));
    assert.equal(f.sends.length, 0); assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transport, undefined);
    await f.store.close();
  }
});

test('reservation and terminal transport evidence cannot be deleted changed or reopened by a later ledger update', async t => {
  const f = await fixture(t); await f.transport.submitMainnetLaunch(f.transportOptions);
  for (const mutate of [row => {delete row.transport;}, row => {row.transport.status = 'reserved';}, row => {row.transport.reservationId = 'replacement';}, row => {row.transport.signature = 'replacement';}, row => {row.transport.approvalHash = '0'.repeat(64);}]) {
    await assert.rejects(f.store.update(state => mutate(state.mainnetLaunchIntents[f.request.mint])));
  }
  assert.equal(f.sends.length, 1); assert.equal((await f.store.read()).mainnetLaunchIntents[f.request.mint].transport.status, 'submitted');
});

test('fee-inclusive simulated creator debit admits the exact cap and refuses one lamport over it', async t => {
  const exact = await fixture(t, {creatorCap: '900015000'});
  assert.equal((await exact.transport.submitMainnetLaunch(exact.transportOptions)).status, 'submitted-original');
  assert.equal(exact.sends.length, 1); await exact.store.close();
  const over = await fixture(t, {creatorCap: '900014999'});
  await assert.rejects(over.transport.submitMainnetLaunch(over.transportOptions), /debit|credit|reserve/i);
  assert.equal(over.sends.length, 0);
  assert.equal((await over.store.read()).mainnetLaunchIntents[over.request.mint].transport, undefined);
});
