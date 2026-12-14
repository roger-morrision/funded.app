#!/usr/bin/env node
// Runs the Mainnet guardian watcher as its own process (own container): only this process
// holds the guardian key, and it reads the reward ledger without writing it.
//
// Env: SOLANA_RPC_URL, FUNDED_V3_FEE_ROUTER_PROGRAM_ID, FUNDED_GUARDIAN_KEYPAIR_FILE,
// AUTOMATIC_REWARD_STORE_PATH or FUNDED_STORE_PATH (as the app), the admin email settings,
// optional FUNDED_GUARDIAN_CHECK_SECONDS (default 60) and FUNDED_GUARDIAN_PAUSE_ON_UNEXPECTED
// (default true; set false to cancel without pausing).
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { Connection, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';
import { rewardLedgerPath } from './reward-ledger-path.mjs';
import { deliverAdminAlert } from './admin-email-delivery.mjs';
import { createGuardianWatch, guardianSender } from './guardian-watch.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';

refuseSelectedLegacySigner();
const env = process.env;
const fail = message => { console.error(`guardian-watch: ${message}`); process.exit(1); };
for (const name of ['SOLANA_RPC_URL', 'FUNDED_V3_FEE_ROUTER_PROGRAM_ID', 'FUNDED_GUARDIAN_KEYPAIR_FILE']) if (!env[name]) fail(`${name} is required.`);
const text = readFileSync(env.FUNDED_GUARDIAN_KEYPAIR_FILE, 'utf8').trim();
const guardian = Keypair.fromSecretKey(text.startsWith('[') ? Uint8Array.from(JSON.parse(text)) : bs58.decode(text));
const connection = new Connection(env.SOLANA_RPC_URL, 'confirmed');
if (await connection.getGenesisHash() !== SOLANA_GENESIS['mainnet-beta']) fail('Mainnet only: the protocol guard exists only in the Mainnet build.');
const ledger = rewardLedgerPath(env);
// A missing ledger must never look like "no intents" (that would cancel every cycle): read the file and fail closed.
const readIntents = async () => JSON.parse(await readFile(ledger, 'utf8')).guardianCycleIntents || {};
const sendAlert = ({ subject, lines }) => deliverAdminAlert({ env, subject, lines, cluster: 'mainnet-beta', origin: env.PUBLIC_APP_URL || env.CORS_ORIGIN || '' });
const watch = createGuardianWatch({ connection, programId: env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID, guardian, readIntents, sendAlert,
  send: guardianSender({ connection, guardian }), pauseOnUnexpected: env.FUNDED_GUARDIAN_PAUSE_ON_UNEXPECTED !== 'false' });
const intervalMs = Math.max(15, Number(env.FUNDED_GUARDIAN_CHECK_SECONDS || 60)) * 1000;
const balance = await connection.getBalance(guardian.publicKey, 'confirmed');
await sendAlert({ subject: 'Guardian watcher started', lines: [`Guardian ${guardian.publicKey.toBase58()} holds ${balance / 1e9} SOL for fees.`,
  `Checks every ${intervalMs / 1000}s against ${ledger}.`] }).catch(error => console.error(`guardian-watch: start alert failed: ${error.message}`));
let failures = 0;
for (;;) {
  try {
    const result = await watch.tick();
    failures = 0;
    console.log(JSON.stringify({ at: new Date().toISOString(), ...result }));
  } catch (error) {
    failures += 1;
    console.error(`guardian-watch: tick failed (${failures}): ${error.message}`);
    if (failures === 5) await sendAlert({ subject: 'Guardian watcher is failing', lines: [`5 checks in a row failed: ${error.message}`] }).catch(() => {});
  }
  await new Promise(resolve => setTimeout(resolve, intervalMs));
}
