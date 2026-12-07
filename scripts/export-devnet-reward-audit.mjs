// Run inside the Devnet app container: node scripts/export-devnet-reward-audit.mjs OUTPUT.json [YYYY-MM-DD]
// Exports scoped public financial records. It reads database credentials, never wallet keys.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import pg from 'pg';
import { rewardLedgerPath } from '../server/reward-ledger-path.mjs';

const [output, requestedDay, ...extra] = process.argv.slice(2);
if (!output || extra.length) throw Error('Usage: export-devnet-reward-audit.mjs OUTPUT.json [YYYY-MM-DD]');
if (process.env.SOLANA_CLUSTER !== 'devnet') throw Error('Export requires the Devnet app environment.');
if (resolve(output) === rewardLedgerPath()) throw Error('Export cannot overwrite the reward ledger.');
const ledger = JSON.parse(await readFile(rewardLedgerPath(), 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const day = requestedDay || Object.keys(ledger.dailyBonusSnapshots || {}).filter(day => day < today).sort().at(-1);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '') || day >= today || !ledger.dailyBonusSnapshots?.[day])
  throw Error('A stored completed UTC day is required.');
const schedules = Object.fromEntries(Object.entries(ledger.schedules || {}).filter(([, row]) => row.kind === 'holder' && row.status === 'paid'));
const dailyBonusSnapshots = { [day]: ledger.dailyBonusSnapshots[day] };
const mints = [...new Set([...Object.values(schedules).map(row => row.mint),
  ...(dailyBonusSnapshots[day].snapshot?.sources || []).map(row => row.mint)])];
const connectionString = process.env.DATABASE_URL_FILE
  ? (await readFile(process.env.DATABASE_URL_FILE, 'utf8')).trim() : process.env.DATABASE_URL;
const db = new pg.Client({ connectionString });
await db.connect(); let rows;
try {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  rows = (await db.query(`SELECT bucket,entity_key,payload FROM state_entities
    WHERE bucket = ANY($1::text[]) AND (payload->>'mint' = ANY($2::text[]) OR bucket = 'v3TokenBonusConversions')`,
  [['launches', 'collections', 'v3Settlements', 'v3CommunityFunding', 'v3TokenBonusSources', 'v3TokenBonusConversions'], mints])).rows;
  await db.query('COMMIT');
} catch (error) { await db.query('ROLLBACK'); throw error; }
finally { await db.end(); }
const state = {};
for (const row of rows) (state[row.bucket] ||= {})[row.entity_key] = row.payload;
const authority = Object.values(state.launches || {})[0]?.pumpFeeRoute?.initialAuthority;
if (!authority) throw Error('Export has no verified launch authority.');
const exported = { cluster: 'devnet', programId: process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID, authority, state,
  ledger: { schedules, dailyBonusSnapshots } };
await mkdir(dirname(resolve(output)), { recursive: true });
await writeFile(output, JSON.stringify(exported) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ output, day, holderSchedules: Object.keys(schedules).length, mints: mints.length, records: rows.length }));
