// Usage: node scripts/verify-devnet-reward-receipts.mjs EXPORT.json RPC_URL_FILE OUTPUT.json
// EXPORT contains only public authority/program IDs, scoped state and reward ledger.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Connection } from '@solana/web3.js';
import { DEVNET_GENESIS_HASH, PROGRAM_ID, PROGRAM_DATA_SHA256 } from './devnet-e2e/config.mjs';
import { readProgramDataEvidence } from '../server/program-data-evidence.mjs';
import { auditRewardReceipts } from './devnet-e2e/reward-receipts.mjs';
import { guardRpcFinancialResponse } from '../server/rpc-financial-integers.mjs';

const [input, rpcFile, output, ...extra] = process.argv.slice(2);
if (!input || !rpcFile || !output || extra.length) throw Error('Usage: verify-devnet-reward-receipts.mjs EXPORT.json RPC_URL_FILE OUTPUT.json');
const data = JSON.parse(await readFile(input, 'utf8'));
if (data.cluster !== 'devnet' || data.programId !== PROGRAM_ID) throw Error('Export is not the configured Devnet program.');
const connection = new Connection((await readFile(rpcFile, 'utf8')).trim(), { commitment: 'finalized', disableRetryOnRateLimit: true,
  fetch: (target, options) => guardRpcFinancialResponse(fetch, target, { ...options, signal: AbortSignal.timeout(20_000) }) });
if (await connection.getGenesisHash() !== DEVNET_GENESIS_HASH) throw Error('RPC is not Devnet.');
const evidence = await readProgramDataEvidence(connection, PROGRAM_ID);
if (!evidence.account?.executable || evidence.sha256 !== PROGRAM_DATA_SHA256) throw Error('Program differs from the pinned Devnet release.');
const result = await auditRewardReceipts({ connection, programId: data.programId, authority: data.authority, state: data.state, ledger: data.ledger });
await mkdir(dirname(resolve(output)), { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ output: resolve(output), holder: result.holder.status, holderSchedules: result.holder.schedules.length,
  dailyBonus: result.dailyBonus.status, dailyPayments: result.dailyBonus.verifiedPayments.length, transactionsSubmitted: 0 }));
if (result.holder.status !== 'verified' || result.dailyBonus.status !== 'verified') process.exitCode = 1;
