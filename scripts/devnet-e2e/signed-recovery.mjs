import assert from 'node:assert/strict';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SystemInstruction, SystemProgram, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { DEVNET_GENESIS_HASH } from './config.mjs';

function signedTransfer(record) {
  assert(record && Number.isSafeInteger(record.lastValidBlockHeight) && record.lastValidBlockHeight > 0);
  const tx = Transaction.from(Buffer.from(record.transactionBase64, 'base64'));
  assert(tx.verifySignatures(), 'Signed transfer bytes have changed.');
  assert.equal(bs58.encode(tx.signature), record.signature, 'Signed transfer identity differs.');
  assert.equal(tx.recentBlockhash, record.blockhash, 'Signed transfer blockhash differs.');
  assert.equal(tx.instructions.length, 1, 'Recovery probe must contain exactly one transfer.');
  assert(tx.instructions[0].programId.equals(SystemProgram.programId));
  const transfer = SystemInstruction.decodeTransfer(tx.instructions[0]);
  assert(transfer.fromPubkey.equals(tx.feePayer) && !transfer.fromPubkey.equals(transfer.toPubkey));
  assert(transfer.lamports > 0n && transfer.lamports <= 1000000n, 'Probe transfer exceeds its 0.001 SOL cap.');
  return { tx, transfer };
}

// Contains signed public wire bytes only. Exclusive creation prevents replacing an
// uncertain attempt; fsync completes before the caller may broadcast.
export async function saveSignedTransfer(path, record) {
  signedTransfer(record);
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify({ schemaVersion: 1, genesis: DEVNET_GENESIS_HASH, ...record }) + '\n'); await file.sync(); }
  finally { await file.close(); }
}

export async function loadSignedTransfer(path) {
  const record = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.genesis, DEVNET_GENESIS_HASH);
  signedTransfer(record);
  return record;
}

// Recovery deliberately has no signer and never broadcasts, refreshes a
// blockhash or constructs a replacement transfer.
export async function recoverSignedTransfer(connection, path) {
  assert.equal(await connection.getGenesisHash(), DEVNET_GENESIS_HASH, 'Recovery requires Devnet.');
  const record = await loadSignedTransfer(path);
  const { tx, transfer } = signedTransfer(record);
  const status = await connection.getSignatureStatus(record.signature, { searchTransactionHistory: true });
  assert.equal(status.value?.confirmationStatus, 'finalized', 'Original transfer is not finalized.');
  assert.equal(status.value.err, null, 'Original transfer failed.');
  const landed = await connection.getTransaction(record.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  assert(landed && landed.slot > 0 && landed.meta?.err === null);
  assert.equal(landed.transaction.signatures[0], record.signature);
  assert(Buffer.from(landed.transaction.message.serialize()).equals(tx.serializeMessage()), 'Finalized message differs from the signed journal.');
  const meta = landed.meta;
  assert(Number.isSafeInteger(meta.fee) && meta.fee >= 0);
  assert(meta.preBalances.every(value => Number.isSafeInteger(value) && value >= 0)
    && meta.postBalances.every(value => Number.isSafeInteger(value) && value >= 0), 'Receipt balances must be exact safe integers.');
  const keys = tx.compileMessage().accountKeys;
  assert.equal(meta.preBalances.length, keys.length);
  assert.equal(meta.postBalances.length, keys.length);
  const delta = key => {
    const index = keys.findIndex(candidate => candidate.equals(key));
    assert(index >= 0);
    return BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]);
  };
  assert.equal(delta(transfer.toPubkey), transfer.lamports, 'Recipient credit differs.');
  assert.equal(delta(transfer.fromPubkey), -transfer.lamports - BigInt(meta.fee), 'Payer debit differs.');
  return { signature: record.signature, slot: landed.slot, recipient: String(transfer.toPubkey), payer: String(transfer.fromPubkey),
    amountLamports: String(transfer.lamports), feeLamports: String(meta.fee), balanceDeltaVerified: true,
    exactMessageVerified: true, transactionsSubmitted: 0 };
}
