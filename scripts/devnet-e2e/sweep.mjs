#!/usr/bin/env node
// Return Devnet SOL from saved throwaway e2e wallet keys to the funder.
// Usage: FUNDED_E2E_LIVE=devnet-ephemeral FUNDED_E2E_FUNDER_KEY_FILE=<file> node scripts/devnet-e2e/sweep.mjs <key dir or .key file>...
// Dry-run (balances only) unless --live is given. Prints public keys and amounts, never secrets.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Connection, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { loadConfig } from './config.mjs';
import { assertLiveAllowed } from './guard.mjs';

const FEE = 5_000;
const keyFiles = paths => paths.flatMap(p => statSync(p).isDirectory()
  ? readdirSync(p).filter(f => f.endsWith('.key')).map(f => join(p, f)) : [p]);
const readKey = file => Keypair.fromSecretKey(bs58.decode(readFileSync(file, 'utf8').trim()));

const args = process.argv.slice(2), live = args.includes('--live'), paths = args.filter(a => a !== '--live');
if (!paths.length) throw new Error('Give at least one key directory or .key file.');
const config = loadConfig(process.env);
const connection = new Connection(config.rpcUrl, { commitment: 'confirmed', disableRetryOnRateLimit: process.env.FUNDED_E2E_RPC_RETRY_429 !== 'true' });
if (live) await assertLiveAllowed({ env: process.env, connection });
const funder = live ? readKey(config.funderKeyFile) : null;
const rent = await connection.getMinimumBalanceForRentExemption(0);
let total = 0;
for (const file of keyFiles(paths)) {
  const key = readKey(file), balance = await connection.getBalance(key.publicKey);
  // A plain system account can be emptied; leave the rent floor if it holds data.
  const info = await connection.getAccountInfo(key.publicKey);
  const keep = info && info.data.length > 0 ? rent : 0;
  const amount = balance - keep - FEE;
  const row = { wallet: key.publicKey.toBase58(), balance, sweep: Math.max(0, amount) };
  if (live && amount > 0) {
    const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: funder.publicKey, lamports: amount }));
    row.signature = await sendAndConfirmTransaction(connection, tx, [key], { commitment: 'confirmed' });
    total += amount;
  }
  console.log(JSON.stringify(row));
}
console.log(JSON.stringify({ mode: live ? 'live' : 'dry-run', sweptLamports: total }));
