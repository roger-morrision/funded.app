import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, PublicKey, Transaction} from '@solana/web3.js';
import {releaseDeveloperTokens, verifyDeveloperRelease, developerReleaseStorageKey} from '../developer-token-release.js';
import {DEVELOPER_TOKEN_LOCK_PROGRAM_ID, developerLockAddresses} from '../developer-token-lock.js';

function fixture() {
  const creator = Keypair.fromSeed(new Uint8Array(32).fill(142));
  const mint = String(Keypair.fromSeed(new Uint8Array(32).fill(143)).publicKey);
  const rows = new Map(), f = {rows, signed: 0, sent: 0, signedWire: null, tx: null};
  const storage = {getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key)};
  const connection = {getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', getLatestBlockhash: async () => ({blockhash: String(Keypair.fromSeed(new Uint8Array(32).fill(144)).publicKey), lastValidBlockHeight: 100}), getTransaction: async () => null, getBlockHeight: async () => 90, getSignatureStatuses: async () => ({value: [null]}), sendRawTransaction: async wire => {f.sent++; f.signedWire = Buffer.from(wire).toString('base64'); throw Error('SYNTHETIC UNKNOWN TRANSPORT');}};
  const provider = {publicKey: creator.publicKey, signTransaction: async tx => {f.signed++; tx.partialSign(creator); f.tx = tx; return tx;}};
  f.args = {connection, provider, mint, creator: String(creator.publicKey), amount: '1234567', programId: DEVELOPER_TOKEN_LOCK_PROGRAM_ID, storage};
  f.key = developerReleaseStorageKey(mint, f.args.creator, f.args.programId);
  return f;
}

test('absent expired developer receipt remains uncertain rather than proving non-payment', async () => {
  const f = fixture(); await releaseDeveloperTokens(f.args);
  const receipt = JSON.parse(f.rows.get(f.key)); f.args.connection.getBlockHeight = async () => 101;
  assert.equal((await verifyDeveloperRelease({...f.args, receipt})).status, 'pending');
});

test('browser developer release retains exact signed original before broadcast and after unknown expiry', async () => {
  const f = fixture(); await releaseDeveloperTokens(f.args);
  const original = JSON.parse(f.rows.get(f.key));
  assert.equal(original.signedTransaction, f.signedWire);
  assert.equal(original.blockhash, f.tx.recentBlockhash);
  assert.equal(original.unsignedMessageBase64, Buffer.from(f.tx.serializeMessage()).toString('base64'));
  f.args.connection.getBlockHeight = async () => 101;
  for (let i = 0; i < 2; i++) assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending');
  assert.deepEqual(JSON.parse(f.rows.get(f.key)), original); assert.equal(f.signed, 1); assert.equal(f.sent, 1);
});

test('a finalized failed browser developer original remains saved without another wallet request', async () => {
  const f = fixture(); await releaseDeveloperTokens(f.args);
  const receipt = f.rows.get(f.key), signature = JSON.parse(receipt).signature;
  f.args.connection.getTransaction = async () => ({transaction: {signatures: [signature]}, meta: {err: {InstructionError: [0, 'Custom']}}});
  for (let i = 0; i < 2; i++) assert.equal((await releaseDeveloperTokens(f.args)).status, 'failed');
  assert.equal(f.rows.get(f.key), receipt); assert.equal(f.signed, 1); assert.equal(f.sent, 1);
});

test('a wallet-signing uncertainty retains the prepared message and cannot create another approval', async () => {
  const f = fixture();
  f.args.provider.signTransaction = async () => {f.signed++; throw Error('SYNTHETIC UNKNOWN WALLET RESULT');};
  await assert.rejects(releaseDeveloperTokens(f.args), /UNKNOWN WALLET/);
  const receipt = JSON.parse(f.rows.get(f.key));
  assert.equal(typeof receipt.unsignedTransaction, 'string'); assert.equal(typeof receipt.unsignedMessageBase64, 'string');
  assert.equal(receipt.signature, undefined);
  assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending'); assert.equal(f.signed, 1); assert.equal(f.sent, 0);
});

test('storage refusal before wallet approval cannot sign or send and retains any acknowledged preparation', async () => {
  for (const mode of ['write-failed', 'acknowledgement-lost']) {
    const f = fixture(), get = f.args.storage.getItem, set = f.args.storage.setItem;
    f.args.storage.setItem = (key, value) => {if (mode === 'write-failed') throw Error('SYNTHETIC STORAGE REFUSAL'); set(key, value);};
    f.args.storage.getItem = key => mode === 'acknowledgement-lost' && f.rows.has(key) ? null : get(key);
    await assert.rejects(releaseDeveloperTokens(f.args), /STORAGE|retained/i);
    assert.equal(f.signed, 0); assert.equal(f.sent, 0);
    if (mode === 'acknowledgement-lost') {
      f.args.storage.getItem = get; f.args.storage.setItem = set;
      assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending'); assert.equal(f.signed, 0);
    }
  }
});

test('changed browser original pointer preserves late signed bytes in its separate archive without sending', async () => {
  const f = fixture(), sign = f.args.provider.signTransaction;
  f.args.provider.signTransaction = async transaction => {const signed = await sign(transaction); f.rows.set(f.key, 'other-context-original'); return signed;};
  await assert.rejects(releaseDeveloperTokens(f.args), /binding changed/i);
  assert.equal(f.rows.get(f.key), 'other-context-original');
  const archive = [...f.rows].find(([key]) => key.startsWith(f.key + ':original:'));
  assert(archive); assert.equal(JSON.parse(archive[1]).signedTransaction, f.tx.serialize().toString('base64'));
  assert.equal(f.signed, 1); assert.equal(f.sent, 0);
});

test('late expired wallet output is archived and never sent or refreshed', async () => {
  const f = fixture(), sign = f.args.provider.signTransaction;
  f.args.provider.signTransaction = async transaction => {const signed = await sign(transaction); f.args.connection.getBlockHeight = async () => 101; return signed;};
  assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending');
  const saved = f.rows.get(f.key); assert.equal(JSON.parse(saved).signedTransaction, f.tx.serialize().toString('base64'));
  assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending');
  assert.equal(f.rows.get(f.key), saved); assert.equal(f.signed, 1); assert.equal(f.sent, 0);
});

test('failed signed-original storage keeps prepared uncertainty and never broadcasts', async () => {
  const f = fixture(), set = f.args.storage.setItem;
  f.args.storage.setItem = (key, value) => {if (key.includes(':original:')) throw Error('SYNTHETIC SIGNED ARCHIVE FAILURE'); set(key, value);};
  await assert.rejects(releaseDeveloperTokens(f.args), /SIGNED ARCHIVE/);
  assert.equal(JSON.parse(f.rows.get(f.key)).status, 'awaiting-wallet-signature');
  assert.equal((await releaseDeveloperTokens(f.args)).status, 'pending'); assert.equal(f.signed, 1); assert.equal(f.sent, 0);
});

test('native developer release proof exposes its finalized slot and refuses a missing slot', async () => {
  const f = fixture(); await releaseDeveloperTokens(f.args);
  const receipt = JSON.parse(f.rows.get(f.key)), addresses = developerLockAddresses(f.args);
  const data = Buffer.alloc(105); Buffer.from('c9e00b0c19713f1d', 'hex').copy(data);
  new PublicKey(f.args.mint).toBuffer().copy(data, 8); new PublicKey(f.args.creator).toBuffer().copy(data, 40);
  data.writeBigUInt64LE(1234567n, 72); data.writeBigInt64LE(100000n, 80); data.writeBigInt64LE(143200n, 88); data.writeBigInt64LE(143300n, 96); data[104] = addresses.bump;
  f.args.connection.getAccountInfo = async () => ({owner: new PublicKey(f.args.programId), executable: false, data});
  const balance = (owner, amount) => ({mint: f.args.mint, owner, uiTokenAmount: {amount}});
  const native = {slot: 500, transaction: {signatures: [receipt.signature], message: f.tx.compileMessage()}, meta: {err: null, preTokenBalances: [balance(String(addresses.lock), '1234567'), balance(f.args.creator, '0')], postTokenBalances: [balance(String(addresses.lock), '0'), balance(f.args.creator, '1234567')]}};
  f.args.connection.getTransaction = async () => native;
  assert.equal((await verifyDeveloperRelease({...f.args, receipt})).slot, 500);
  delete native.slot; await assert.rejects(verifyDeveloperRelease({...f.args, receipt}), /slot/i);
});
