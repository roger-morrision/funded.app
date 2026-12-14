import { PublicKey, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';
import { buildCancelRewardCycle, buildSetProtocolPause, deriveRouterHeader, parseProtocolGuard } from '../protocol-guard.js';
import { parseCycleFields } from './reward-account-codec.mjs';
import { rewardDiscriminator } from './reward-rent.mjs';
import { rewardReserveAddress } from './automatic-reward-chain.mjs';
import { intentMismatch } from './guardian-cycle-intents.mjs';

// Mainnet guardian watcher. Owner decision 2026-12-07: guardian cover runs automatically on
// the server in its own process, holding a guardian key that can only cancel reward cycles
// and pause the protocol (never move funds; the offline upgrade owner unpauses).
//
// Each tick it lists every unpaid reserved reward cycle and compares it with the intent the
// app recorded before creating it. A cycle with no intent, or with any differing field, can
// only come from the operator key acting outside the app, so the watcher cancels it, pauses
// the protocol (unless disabled) and emails the admin. It never acts when it cannot read the
// intents or when the on-chain guardian is not its own key: it alerts instead.
const CYCLE_KINDS = ['RewardCycle', 'RewardBitmapCycle'];
const REALERT_MS = 60 * 60_000;

export function createGuardianWatch({ connection, programId, guardian, readIntents, sendAlert, send,
  pauseOnUnexpected = true, now = Date.now, logger = console }) {
  const program = new PublicKey(programId);
  const guardianKey = guardian?.publicKey?.toBase58() || null;
  const handled = new Map(); // cycle -> 'cancelled' | 'failed'
  const lastAlert = new Map();
  const alertOnce = async (key, subject, lines) => {
    const at = now();
    if (lastAlert.has(key) && at - lastAlert.get(key) < REALERT_MS) return;
    lastAlert.set(key, at);
    try { await sendAlert({ subject, lines }); } catch (error) { logger.error?.(`guardian alert failed: ${error.message}`); }
  };

  async function listOpenCycles() {
    const rows = [];
    for (const kind of CYCLE_KINDS) {
      const filters = [{ memcmp: { offset: 0, bytes: bs58.encode(rewardDiscriminator('account', kind)) } }];
      for (const { pubkey, account } of await connection.getProgramAccounts(program, { commitment: 'confirmed', filters })) {
        let cycle; try { cycle = parseCycleFields(account); } catch { cycle = null; }
        if (!cycle) { rows.push({ address: pubkey.toBase58(), unreadable: true }); continue; }
        if (cycle.reserved && BigInt(cycle.distributedAmount) < BigInt(cycle.totalAmount)) rows.push({ address: pubkey.toBase58(), ...cycle });
      }
    }
    return rows;
  }

  async function tick() {
    const header = await connection.getAccountInfo(deriveRouterHeader(program), 'confirmed');
    const guard = parseProtocolGuard(header?.data);
    const canAct = Boolean(guard && guardianKey && guard.guardian === guardianKey);
    if (!canAct) await alertOnce('guardian-identity', 'Guardian watcher cannot act',
      [guard ? `On-chain guardian ${guard.guardian} is not the watcher key ${guardianKey || '(none loaded)'}.` : 'The protocol guard is not configured on the router.',
        'Unexpected reward cycles will be reported but not cancelled.']);
    let intents;
    try { intents = await readIntents(); if (!intents || typeof intents !== 'object') throw new Error('No intent ledger.'); }
    catch (error) {
      await alertOnce('intents-unreadable', 'Guardian watcher cannot read cycle intents', [String(error.message || error), 'No cycle was cancelled.']);
      return { ok: false, reason: 'intents-unreadable' };
    }
    const suspicious = [];
    for (const cycle of await listOpenCycles()) {
      if (handled.get(cycle.address) === 'cancelled') continue;
      const mismatch = cycle.unreadable ? ['unreadable-layout'] : intentMismatch(intents[cycle.address], cycle);
      if (mismatch) suspicious.push({ cycle, mismatch });
    }
    if (!suspicious.length) return { ok: true, suspicious: 0, canAct, paused: guard?.paused ?? null };
    const results = [];
    let pausedNow = false;
    if (canAct && pauseOnUnexpected && !guard.paused) {
      try { results.push(`pause: ${await send([buildSetProtocolPause({ programId, signer: guardianKey, paused: true })])}`); pausedNow = true; }
      catch (error) { results.push(`pause failed: ${String(error.message || error).slice(0, 200)}`); }
    }
    for (const { cycle, mismatch } of suspicious) {
      const line = `cycle ${cycle.address} total ${cycle.totalAmount ?? '?'} ${cycle.asset ?? ''} payout ${cycle.payoutAt ? new Date(cycle.payoutAt * 1000).toISOString() : '?'}: ${mismatch.join(', ')}`;
      if (!canAct || cycle.unreadable) { results.push(`${line} -> NOT cancelled`); continue; }
      try {
        const reserve = rewardReserveAddress({ programId, vault: cycle.vault, asset: cycle.asset });
        const signature = await send([buildCancelRewardCycle({ programId, signer: guardianKey, reserve, cycle: cycle.address })]);
        handled.set(cycle.address, 'cancelled');
        results.push(`${line} -> cancelled ${signature}`);
      } catch (error) {
        handled.set(cycle.address, 'failed');
        results.push(`${line} -> cancel FAILED: ${String(error.message || error).slice(0, 200)}`);
      }
    }
    logger.warn?.(`guardian: ${results.join(' | ')}`);
    await alertOnce(`suspicious:${suspicious.map(s => s.cycle.address).sort().join(',')}:${results.length}`,
      `Guardian acted on ${suspicious.length} unexpected reward cycle(s)`,
      [...results, pausedNow ? 'Protocol paused. Only the offline upgrade owner can unpause after review.' : 'Protocol pause unchanged.',
        'An unexpected cycle means the operator key signed outside the app. Rotate it before unpausing.']);
    return { ok: true, suspicious: suspicious.length, canAct, paused: pausedNow || guard?.paused, results };
  }
  return { tick };
}

// Signs with the guardian (fee payer) and waits for confirmed commitment.
export function guardianSender(options) {
  refuseSelectedLegacySigner();
  const { connection, guardian } = options;
  return async instructions => {
    refuseSelectedLegacySigner();
    const latest = await connection.getLatestBlockhash('confirmed');
    refuseSelectedLegacySigner();
    const tx = new Transaction({ feePayer: guardian.publicKey, recentBlockhash: latest.blockhash }).add(...instructions);
    tx.sign(guardian);
    refuseSelectedLegacySigner();
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed' });
    refuseSelectedLegacySigner();
    const status = await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    if (status.value?.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(status.value.err)}`);
    return signature;
  };
}
