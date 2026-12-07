import { Transaction } from '@solana/web3.js';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { apiCheck, hasEnv } from './common.mjs';

const LOCK_SECONDS = 300;
const DEVELOPER_BUY_SOL = 0.01;
const realSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Escrow program errors (instruction 1 follows the idempotent ATA create): 6000 StillLocked, 6001 AlreadyReleased.
const lockError = code => JSON.stringify({ InstructionError: [1, { Custom: code }] });
const STILL_LOCKED = lockError(6000);
const ALREADY_RELEASED = lockError(6001);

// Simulates (never sends) a signed release; returns the program error, or null if it would succeed.
async function simulateRelease(connection, keypair, { mint, creator, programId, developerReleaseInstructions }) {
  const { blockhash } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: keypair.publicKey, recentBlockhash: blockhash })
    .add(...developerReleaseInstructions({ mint, creator, programId }));
  tx.sign(keypair);
  const { value } = await connection.simulateTransaction(tx);
  return value.err ? JSON.stringify(value.err) : null;
}

async function readLock(connection, { mint, creator, programId, developerLockAddresses, decodeDeveloperTokenLock }) {
  const { lock } = developerLockAddresses({ mint, creator, programId });
  return decodeDeveloperTokenLock(await connection.getAccountInfo(lock, 'finalized'), { mint, creator, programId });
}

export default defineFlow({
  id: 'developer-unlock', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['developer-unlock'],
  steps: [`Launch with a ${DEVELOPER_BUY_SOL} SOL developer buy locked for ${LOCK_SECONDS}s (Devnet build minimum)`,
    'Verify the escrow holds the developer tokens and a release before unlock is rejected (simulated, nothing sent)',
    'After the unlock time, release with the original creator wallet, or accept the Devnet server auto-release if it landed first, and verify the finalized token deltas',
    'Verify the escrow is marked released, only the creator received the tokens, and a repeat release is rejected'],
  pre: async ctx => [
    await apiCheck(ctx, 'developer-lock-config', '/api/launch-reserve-config',
      d => d.developerTokenLock?.ready === true && (d.developerTokenLock.lockPeriodsSeconds || [d.developerTokenLock.lockSeconds]).includes(LOCK_SECONDS)),
    hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE'),
  ],
  async run(ctx) {
    const lockLib = await import('../../../developer-token-lock.js');
    const { releaseDeveloperTokens } = await import('../../../developer-token-release.js');
    const sleep = ctx.sleep || realSleep;
    const { connection } = ctx.chain;
    const config = await ctx.api.get('/api/launch-reserve-config');
    const programId = config.data?.developerTokenLock?.programId;
    const launch = await freshLaunch(ctx, 'developer-unlock', { lockSeconds: LOCK_SECONDS, tag: 'unlock', developerBuySol: DEVELOPER_BUY_SOL });
    ctx.state.launch = launch;
    const creator = ctx.wallets.get('creator-developer-unlock');
    const ids = { mint: launch.mint, creator: launch.creator, programId, ...lockLib };
    const locked = await readLock(connection, ids);
    if (BigInt(locked.amount) <= 0n || BigInt(locked.amount) !== BigInt(launch.developerBaseUnits)) throw new Error(`Escrow holds ${locked.amount}, expected ${launch.developerBaseUnits}.`);
    if (locked.unlockAt - locked.lockedAt !== LOCK_SECONDS || locked.releasedAt) throw new Error('Escrow lock period or release state is wrong.');
    const earlyError = await simulateRelease(connection, creator, ids);
    if (earlyError !== STILL_LOCKED) throw new Error(`A release before the unlock time was not rejected as StillLocked: ${earlyError}`);
    // Wait for the cluster clock to pass the unlock time. On Devnet the server's auto-release job
    // may release first (paid by the V3 authority, tokens to the creator); either path is accepted.
    await sleep(Math.max(0, locked.unlockAt * 1000 - Date.now()) + 20_000);
    const memory = new Map();
    const storage = { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) };
    const provider = { publicKey: creator.publicKey, signTransaction: async tx => { tx.partialSign(creator); return tx; } };
    let release = null, releasedBy = null;
    for (let i = 0; i < 24 && !releasedBy; i += 1) {
      if ((await readLock(connection, ids)).releasedAt) { releasedBy = 'server-auto-release'; break; }
      const error = await simulateRelease(connection, creator, ids);
      if (!error) {
        release = await releaseDeveloperTokens({ connection, provider, mint: launch.mint, creator: launch.creator, amount: locked.amount, programId, storage });
        if (release.status === 'finalized') releasedBy = 'creator';
        else if (release.status !== 'pending' && !(await readLock(connection, ids)).releasedAt) throw new Error(`Creator release failed: ${JSON.stringify(release)}`);
      } else if (error !== STILL_LOCKED && error !== ALREADY_RELEASED) throw new Error(`Unexpected release rejection: ${error}`);
      if (!releasedBy) await sleep(10_000);
    }
    if (!releasedBy) throw new Error('Escrow was not released within 4 minutes after the unlock time.');
    if (releasedBy === 'server-auto-release') {
      const { lock } = lockLib.developerLockAddresses(ids);
      const sigs = await connection.getSignaturesForAddress(lock, { limit: 10 }, 'finalized');
      release = { status: 'finalized', signature: sigs.find(row => !row.err)?.signature || null };
    }
    return { mint: launch.mint, creator: launch.creator, programId, launchSignature: launch.signature,
      amount: locked.amount, lockedAt: locked.lockedAt, unlockAt: locked.unlockAt, earlyRejection: earlyError, releasedBy, release };
  },
  async verify(ctx, r) {
    const lockLib = await import('../../../developer-token-lock.js');
    const { connection } = ctx.chain;
    const ids = { mint: r.mint, creator: r.creator, programId: r.programId, ...lockLib };
    const state = await readLock(connection, ids);
    if (!state.releasedAt || state.amount !== r.amount) throw new Error('Escrow is not marked released for the locked amount.');
    const { vault, source } = lockLib.developerLockAddresses(ids);
    const vaultBalance = await connection.getTokenAccountBalance(vault, 'finalized').then(b => b.value.amount).catch(() => '0');
    const creatorBalance = (await connection.getTokenAccountBalance(source, 'finalized')).value.amount;
    if (vaultBalance !== '0') throw new Error(`Escrow vault still holds ${vaultBalance}.`);
    if (BigInt(creatorBalance) !== BigInt(r.amount)) throw new Error(`Creator holds ${creatorBalance}, expected ${r.amount}.`);
    const repeatError = await simulateRelease(connection, ctx.wallets.get('creator-developer-unlock'), ids);
    if (repeatError !== ALREADY_RELEASED) throw new Error(`A repeat release was not rejected as AlreadyReleased: ${repeatError}`);
    return { mint: r.mint, amount: r.amount, unlockAt: new Date(r.unlockAt * 1000).toISOString(), earlyRejection: r.earlyRejection,
      releasedBy: r.releasedBy, releaseSignature: r.release.signature, releasedAt: new Date(state.releasedAt * 1000).toISOString(), creatorBalance, repeatRejection: repeatError };
  },
});
