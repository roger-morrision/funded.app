import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import bs58 from 'bs58';
import { DEVNET_GENESIS_HASH } from '../scripts/devnet-e2e/config.mjs';
import { saveSignedTransfer, recoverSignedTransfer } from '../scripts/devnet-e2e/signed-recovery.mjs';

function fixture() {
  const payer = Keypair.generate(), recipient = Keypair.generate().publicKey;
  const block = { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 };
  const transaction = new Transaction({ feePayer: payer.publicKey, recentBlockhash: block.blockhash })
    .add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 1000000 }));
  transaction.sign(payer);
  const signature = bs58.encode(transaction.signature);
  const record = { signature, transactionBase64: transaction.serialize().toString('base64'), ...block };
  const message = transaction.compileMessage();
  const before = message.accountKeys.map(key => key.equals(payer.publicKey) ? 2000000 : 0);
  const after = message.accountKeys.map(key => key.equals(payer.publicKey) ? 995000 : key.equals(recipient) ? 1000000 : 0);
  const tx = { slot: 10, transaction: { signatures: [signature], message },
    meta: { err: null, fee: 5000, preBalances: before, postBalances: after } };
  let reads = 0;
  const connection = { getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getSignatureStatus: async () => ({ value: { confirmationStatus: 'finalized', err: null } }),
    getTransaction: async () => { reads++; return tx; },
    sendRawTransaction: async () => { throw Error('Recovery must never broadcast.'); } };
  return { record, connection, tx, signature, recipient, reads: () => reads };
}

test('saved signed transfer recovers exact finalized debit and credit without signer or broadcast', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'signed-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'attempt.json'), f = fixture();
  await saveSignedTransfer(file, f.record);
  const saved = await readFile(file, 'utf8');
  assert(!saved.includes('secretKey'));
  const proof = await recoverSignedTransfer(f.connection, file);
  assert.equal(proof.signature, f.signature);
  assert.equal(proof.amountLamports, '1000000');
  assert.equal(proof.recipient, String(f.recipient));
  assert.equal(proof.transactionsSubmitted, 0);
  assert.equal(proof.balanceDeltaVerified, true);
  await assert.rejects(saveSignedTransfer(file, f.record), /exist/i);
});

test('recovery refuses wrong network, unfinalized, failed or altered receipts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'signed-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [i, corrupt] of [
    f => { f.connection.getGenesisHash = async () => 'mainnet'; },
    f => { f.connection.getSignatureStatus = async () => ({ value: null }); },
    f => { f.tx.meta.err = { failed: true }; },
    f => { f.tx.transaction.signatures = ['different']; },
    f => { f.tx.meta.postBalances[1]--; },
    f => { f.tx.meta.preBalances[0] = Number.MAX_SAFE_INTEGER + 1; },
    f => { f.tx.transaction.message.recentBlockhash = Keypair.generate().publicKey.toBase58(); },
  ].entries()) {
    const f = fixture(), file = join(dir, `${i}.json`);
    await saveSignedTransfer(file, f.record); corrupt(f);
    await assert.rejects(recoverSignedTransfer(f.connection, file));
  }
});

test('saving refuses an altered signed wire or mismatched signature before any journal is accepted', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'signed-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = fixture();
  await assert.rejects(saveSignedTransfer(join(dir, 'bad.json'), { ...f.record, signature: bs58.encode(new Uint8Array(64).fill(7)) }));
  const tx = Transaction.from(Buffer.from(f.record.transactionBase64, 'base64'));
  tx.instructions[0].data[4] ^= 1;
  await assert.rejects(saveSignedTransfer(join(dir, 'wire.json'), { ...f.record,
    transactionBase64: tx.serialize({ verifySignatures: false }).toString('base64') }));
});
