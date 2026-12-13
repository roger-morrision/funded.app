import { allocationAuditHash } from './allocation-audit-hash.mjs';
import { requireSolanaCluster } from '../solana-network.js';
import { recordedV3Collections } from './v3-settlement-status.mjs';
import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const scope = 'all-recorded-v3-collections';
const reasons = new Set(['no-v3-collections','verification-budget-exceeded','approved-program-unavailable',
  'approved-program-unverified','record-mismatch-or-pending','collection-proof-unavailable',
  'settlement-proof-unavailable','settlement-authorization-mismatch','finalized-evidence-unavailable',
  'v3-settlement-disabled','verification-timeout','invalid-verification-result']);
const evidence = (recorded, reason, extra = {}) => ({
  verified: false, scope, recorded, checked: 0, reason, ...extra,
});

// The cache belongs to one server instance. Only the existing proof verifier
// can produce a verified result; requests never wait for its full RPC budget.
export function createSettlementStatusReader({ readSnapshot, verify,
  now = Date.now, responseWaitMs = 250, verificationTimeoutMs = 30_000,
  maxAgeMs = 60_000, snapshotTimeoutMs = 6_000, progressRetryMs = maxAgeMs,
  autoResumeProgress = false }) {
  for (const [value,limit] of [[responseWaitMs,500],[verificationTimeoutMs,30_000],
    [snapshotTimeoutMs,6_000],[maxAgeMs,60_000],[progressRetryMs,maxAgeMs]])
    if (!Number.isSafeInteger(value) || value <= 0 || value > limit)
      throw new RangeError('Status timing budgets must stay within their supported limits.');
  let reading, running, completed, latestKey, continuation;
  const worker = createWorkerLifecycle({name:'settlement-status',group:'maintenance'});
  function cancelContinuation() {
    if (continuation) worker.cancelTimeout(continuation.timer);
    continuation = null;
  }
  // Include aborted dependencies that have not acknowledged cancellation. A
  // healthy replacement is allowed, but uncooperative providers cannot cause
  // an unbounded accumulation of retired work across successive timeouts.
  const inventoryReads = new Set(), verificationJobs = new Set();
  function tracked(name, work, active) {
    const promise = trackProcessOperation(name,()=>Promise.resolve().then(work)); active.add(promise);
    void promise.then(() => active.delete(promise), () => active.delete(promise));
    return promise;
  }

  function readInputs() {
    if(worker.stopped)return Promise.reject(new Error('Status inventory admission closed.'));
    if (!reading) {
      if (inventoryReads.size >= 2) {
        completed = null; latestKey = null;
        return Promise.reject(new Error('Status inventory capacity unavailable.'));
      }
      const controller = new AbortController(); let timer, task;
      task = Promise.race([
        tracked('settlement-status-inventory',() => readSnapshot({signal:controller.signal}),inventoryReads),
        new Promise((_,reject) => { timer = setTimeout(() => {
          controller.abort(); reject(new Error('Status inventory read timed out.'));
        },snapshotTimeoutMs); }),
      ]).then(input => {
        const cluster = requireSolanaCluster(input.identity?.cluster);
        const collections = recordedV3Collections(input.state,cluster);
        const launches = {}, v3Settlements = {};
        for (const row of Object.values(collections)) {
          if (input.state?.launches?.[row.mint]) launches[row.mint] = input.state.launches[row.mint];
          if (input.state?.v3Settlements?.[row.signature])
            v3Settlements[row.signature] = input.state.v3Settlements[row.signature];
        }
        // Freeze the verification inputs even if a fixture/store reuses objects.
        const snapshot = structuredClone({ identity: input.identity,
          state: { collections, launches, v3Settlements } });
        return { ...snapshot, recorded: Object.keys(collections).length,
          key: allocationAuditHash(snapshot) };
      }).catch(error => { cancelContinuation(); completed = null; latestKey = null; throw error; })
        .finally(() => {
          clearTimeout(timer); controller.abort(); if (reading === task) reading = null;
        });
      reading = task;
    }
    return reading;
  }

  const pending = context => evidence(context?.recorded ?? null,
    context ? 'verification-pending' : 'snapshot-pending', { status: 'pending',
      ...(context?.key===completed?.key&&completed?.proof.verified ? {
        refreshing:true,lastVerified:{...structuredClone(completed.proof),
          checkedAt:new Date(completed.checkedAt).toISOString(),
          expiresAt:new Date(completed.checkedAt+maxAgeMs).toISOString(),fresh:false}} : {}) });
  const present = (entry, cached) => structuredClone({ ...entry.proof,
    status: entry.proof.verified ? 'verified' : 'unavailable',
    checkedAt: new Date(entry.checkedAt).toISOString(),
    expiresAt: new Date(entry.checkedAt + entry.ttlMs).toISOString(), cached });

  function start(context, resumeUntil = now() + 300_000) {
    if(worker.stopped)return unavailable();
    cancelContinuation();
    if (verificationJobs.size >= 2)
      return evidence(context.recorded,'verification-capacity-unavailable',{status:'unavailable'});
    const controller = new AbortController();
    const slot = { key: context.key, controller };
    running = slot;
    let timer, progressed = false, failed = false;
    const raw = tracked('settlement-status-proof',async () => {
      const proof = await verify({ ...context, signal: controller.signal,
        onProgress: () => { if (!controller.signal.aborted) progressed = true; },
        onFailure: () => { if (!controller.signal.aborted) failed = true; } });
      if (controller.signal.aborted) return evidence(context.recorded, 'verification-timeout');
      // Observe the inventory again even if no other request arrived while the
      // scan ran. Its completion must not certify an input that has since changed.
      const current = await readInputs();
      if (controller.signal.aborted) return evidence(context.recorded, 'verification-timeout');
      if (current.key !== context.key) {
        latestKey = current.key;
        return evidence(context.recorded, 'verification-inputs-changed');
      }
      return proof;
    },verificationJobs);
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(evidence(context.recorded, 'verification-timeout'));
      }, verificationTimeoutMs);
    });
    slot.promise = Promise.race([raw, deadline]).catch(() =>
      evidence(context.recorded, 'finalized-evidence-unavailable')).then(proof => {
      clearTimeout(timer); controller.abort();
      if (!proof || proof.scope !== scope || typeof proof.verified !== 'boolean'
        || proof.recorded !== context.recorded || !Number.isSafeInteger(proof.checked)
        || proof.checked < 0 || proof.checked > context.recorded
        || (proof.verified && (!context.recorded || context.recorded > 100 || proof.checked !== context.recorded
          || proof.failed || proof.failures?.length)))
        proof = evidence(context.recorded, 'invalid-verification-result');
      if (latestKey !== context.key || running !== slot) {
        if (running === slot) running = null;
        return pending(context);
      }
      const safe = {verified:proof.verified,scope,recorded:proof.recorded,checked:proof.checked};
      if (Number.isSafeInteger(proof.recoveredRecords) && proof.recoveredRecords >= 0
        && proof.recoveredRecords <= proof.checked) safe.recoveredRecords = proof.recoveredRecords;
      if (!proof.verified) {
        safe.reason = reasons.has(proof.reason) ? proof.reason : 'finalized-evidence-unavailable';
        if (Number.isSafeInteger(proof.verifiedRecords) && proof.verifiedRecords >= 0
          && proof.verifiedRecords <= proof.checked) safe.verifiedRecords = proof.verifiedRecords;
        if (Number.isSafeInteger(proof.failed) && proof.failed >= 0
          && proof.failed <= context.recorded) safe.failed = proof.failed;
        if (Array.isArray(proof.failures)) safe.failures = proof.failures.slice(0,context.recorded).map(row => ({
          ...(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row?.mint) ? {mint:row.mint} : {}),
          ...(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row?.collectionSignature)
            ? {collectionSignature:row.collectionSignature} : {}),
          reason:reasons.has(row?.reason) ? row.reason : 'finalized-evidence-unavailable',
        }));
      }
      // A cold scan can need several bounded passes. Resume saved proof work
      // before its five-minute checkpoints expire, without accelerating failed
      // RPCs or scans that saved no new evidence.
      const ttlMs = !safe.verified && safe.reason === 'verification-timeout' && progressed && !failed
        ? progressRetryMs : maxAgeMs;
      completed = { key: context.key, proof: safe, checkedAt: now(), ttlMs };
      if (running === slot) running = null;
      if (!worker.stopped && autoResumeProgress && context.identity.cluster === 'devnet'
        && !safe.verified && safe.reason === 'verification-timeout' && progressed && !failed
        && now() + ttlMs + verificationTimeoutMs <= resumeUntil) {
        // A sparse status audience must not strand complete finalized proofs.
        // Only productive Devnet passes continue, inside the original checkpoint
        // horizon. Every pass retains its own deadline and fresh inventory gate.
        const entry = completed, next = {};
        continuation = next;
        next.timer = worker.timeout(async () => {
          try {
            if (continuation !== next || completed !== entry || running || latestKey !== context.key) return;
            const current = await readInputs();
            if (continuation !== next || completed !== entry || running || latestKey !== context.key
              || current.key !== context.key || now() + verificationTimeoutMs > resumeUntil) return;
            await start(current, resumeUntil);
          } catch { /* A failed fresh inventory read stops this continuation. */ }
          finally { if (continuation === next) continuation = null; }
        }, ttlMs);
        next.timer.unref?.();
      }
      return present(completed, false);
    });
    return slot.promise;
  }

  const unavailable=()=>evidence(null,'snapshot-unavailable',{status:'unavailable'});
  async function read(expectedIdentity) {
    if(worker.stopped)return unavailable();
    let context, timer;
    const refresh = async () => {
      context = await readInputs();
      if (expectedIdentity && allocationAuditHash(context.identity) !== allocationAuditHash(expectedIdentity))
        return pending(context);
      latestKey = context.key;
      const age = completed ? now() - completed.checkedAt : Infinity;
      if (completed?.key === context.key && age >= 0 && age < completed.ttlMs)
        return present(completed, true);
      if(completed?.key!==context.key){cancelContinuation();completed=null;}
      if (running) {
        if (running.key !== context.key) return pending(context);
        return running.promise;
      }
      return start(context);
    };
    try {
      const work=worker.run(()=>refresh().catch(unavailable));
      return (await Promise.race([work,new Promise(resolve => {
        timer = setTimeout(() => resolve(pending(context)), responseWaitMs);
      })])) || unavailable();
    } catch { return unavailable(); }
    finally { clearTimeout(timer); }
  }
  function stop(){worker.stop();cancelContinuation();}
  return Object.defineProperties(read,{stop:{value:stop},drain:{value:worker.drain}});
}
