// Bounded isolated Devnet process-crash probe. Uses faucet funds and a single
// 0.001 SOL system transfer. No service authority or account-owner keys.
import { fork } from 'node:child_process';
import { readFile, writeFile, mkdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Connection, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { createChain } from './chain.mjs';
import { DEVNET_GENESIS_HASH } from './config.mjs';
import { saveSignedTransfer, recoverSignedTransfer, loadSignedTransfer } from './signed-recovery.mjs';

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, broadcast: { type: 'boolean' },
  'rpc-file': { type: 'string' }, journal: { type: 'string' }, output: { type: 'string' },
  'funder-file': { type: 'string' }, 'funder-wallet': { type: 'string' },
} });
if (!values.live || !values.journal || !values.output) throw Error('Requires --live --journal PATH --output PATH [--rpc-file PATH].');
const journal = resolve(values.journal), output = resolve(values.output);
async function fileIdentity(path) {
  const original = resolve(path), suffix = [];
  let parent = original, canonical;
  for (;;) {
    try { canonical = join(await realpath(parent), ...suffix); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || dirname(parent) === parent) throw error;
      suffix.unshift(basename(parent)); parent = dirname(parent);
    }
  }
  const info = await stat(original).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  return { canonical: process.platform === 'win32' ? canonical.toLowerCase() : canonical,
    inode: info?.ino ? `${info.dev}:${info.ino}` : null };
}
const identities = await Promise.all([journal, output, values['rpc-file'], values['funder-file']].filter(Boolean).map(fileIdentity));
for (let i = 0; i < identities.length; i++) for (const other of identities.slice(i + 1)) {
  if (identities[i].canonical === other.canonical || identities[i].inode && identities[i].inode === other.inode)
    throw Error('Output, journal and input files must be separate.');
}
if (Boolean(values['funder-file']) !== Boolean(values['funder-wallet'])) throw Error('A QA funder file requires its expected public wallet.');
if (values.broadcast && !process.send) throw Error('Broadcast worker requires its parent process.');
const url = values['rpc-file'] ? (await readFile(values['rpc-file'], 'utf8')).trim() : 'https://api.devnet.solana.com';
const connection = new Connection(url, { commitment: 'finalized', disableRetryOnRateLimit: true,
  fetch: (target, options) => fetch(target, { ...options, signal: AbortSignal.timeout(20000) }) });
if (await connection.getGenesisHash() !== DEVNET_GENESIS_HASH) throw Error('Probe requires Devnet.');

if (values.broadcast) {
  const record = await loadSignedTransfer(journal);
  // Only the parent signs, persists and supplies this bounded transaction.
  const signature = await connection.sendRawTransaction(Buffer.from(record.transactionBase64, 'base64'), { skipPreflight: false, maxRetries: 0 });
  if (signature !== record.signature) throw Error('Submitted identity differs.');
  process.send({ type: 'submitted', signature });
  // The parent kills this process before any confirmation or journal update.
  setInterval(() => {}, 1000);
} else {
  const report = { checkedAt: new Date().toISOString(), scope: 'isolated-live-devnet-system-transfer-crash-recovery',
    status: 'unverified', productionWorkerFaultInjected: false, signerKeysSaved: false,
    maximumTransferLamports: '1000000', transactionsSubmittedDuringRecovery: 0 };
  await mkdir(dirname(output), { recursive: true });
  let payer, funder;
  try {
    // Resuming an existing journal is strictly read-only and never funds or signs.
    if (await readFile(journal).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
      report.proof = await recoverSignedTransfer(connection, journal);
      report.status = 'reconciled-existing-attempt';
    } else {
      payer = Keypair.generate();
      const recipient = Keypair.generate().publicKey;
      report.payer = String(payer.publicKey); report.recipient = String(recipient);
      if (values['funder-file']) {
        funder = Keypair.fromSecretKey(bs58.decode((await readFile(values['funder-file'], 'utf8')).trim()));
        if (String(funder.publicKey) !== values['funder-wallet']) throw Error('QA funder identity differs.');
        const balance = await connection.getBalance(funder.publicKey, 'finalized');
        if (balance < 13005000) throw Error('QA funder must retain a 0.01 SOL floor.');
        report.fundingSignature = await createChain(connection).transfer(funder, payer.publicKey, 3000000n);
        report.funder = String(funder.publicKey);
      } else {
        report.faucetSignature = await connection.requestAirdrop(payer.publicKey, 3000000);
      }
      const started = Date.now();
      while (await connection.getBalance(payer.publicKey, 'finalized') < 3000000) {
        if (Date.now() - started > 90000) throw Error('Faucet funding did not finalize.');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      const prepared = new Error('prepared-only');
      const chain = createChain(connection, { persistSigned: async record => { await saveSignedTransfer(journal, record); throw prepared; } });
      try { await chain.transfer(payer, recipient, 1000000n); }
      catch (error) { if (error !== prepared) throw error; }
      const args = ['--live', '--journal', journal, '--output', output, '--broadcast',
        ...(values['rpc-file'] ? ['--rpc-file', values['rpc-file']] : [])];
      const child = fork(fileURLToPath(import.meta.url), args, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      let submitted = false;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('Broadcast worker timed out. Original journal retained.')); }, 30000);
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.on('message', message => {
          if (message?.type !== 'submitted') return;
          submitted = true; report.signature = message.signature;
          report.crashAt = new Date().toISOString(); child.kill('SIGKILL');
        });
        child.once('exit', () => { clearTimeout(timer); submitted ? resolve() : reject(Error('Worker exited before submission was acknowledged. Journal retained.')); });
      });
      report.workerKilledBeforeConfirmation = true;
      report.statusAtRecovery = (await connection.getSignatureStatus(report.signature, { searchTransactionHistory: true })).value?.confirmationStatus || 'unknown';
      const deadline = Date.now() + 90000;
      while (true) {
        const status = (await connection.getSignatureStatus(report.signature, { searchTransactionHistory: true })).value;
        if (status?.err) throw Error('Original transaction failed on chain.');
        if (status?.confirmationStatus === 'finalized') break;
        if (Date.now() > deadline) throw Error('Original transaction remains uncertain. Journal retained; do not re-sign.');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      report.proof = await recoverSignedTransfer(connection, journal);
      const replay = await recoverSignedTransfer(connection, journal);
      if (replay.signature !== report.proof.signature) throw Error('Recovery identity changed.');
      report.duplicateRecoveryVerified = true;
      report.status = report.statusAtRecovery === 'finalized' ? 'finalized-before-observation' : 'verified';
      if (report.status !== 'verified') process.exitCode = 1;
    }
  } catch (error) {
    report.error = String(error.message).replace(/https?:\/\/[^\s"']+/g, '[redacted-url]').slice(0, 300);
    process.exitCode = 1;
  } finally {
    if (funder && payer && report.proof) {
      try {
        const remaining = await connection.getBalance(payer.publicKey, 'finalized');
        if (remaining > 5000) report.refundSignature = await createChain(connection).transfer(payer, funder.publicKey, BigInt(remaining - 5000));
      } catch (error) { report.refundError = 'QA refund needs reconciliation; original attempt retained.'; process.exitCode = 1; }
    } else if (report.fundingSignature) report.cleanupPending = 'Original transfer is unresolved; do not sweep its fee payer.';
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  }
}
