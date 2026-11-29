import { readFileSync } from 'node:fs';
import { shouldAttemptV3Buyback } from '../server/v3-buyback-worker-policy.mjs';
import { createWorkerLifecycle, WorkerStoppingError } from './worker-lifecycle.mjs';
import { createTradeWakePoll } from './trade-wake-poll.mjs';
import { recordWorkerCycle } from './worker-health.mjs';

if (process.env.SOLANA_CLUSTER !== 'devnet') throw new Error('Automatic V3 buyback worker is Devnet-only.');
const endpoint = new URL(process.env.FUNDED_INTERNAL_APP_URL || 'http://app:8787');
const origin = process.env.CORS_ORIGIN || 'https://richpad.fun';
const token = String(process.env.FUNDED_API_TOKEN || (process.env.FUNDED_API_TOKEN_FILE
  ? readFileSync(process.env.FUNDED_API_TOKEN_FILE, 'utf8') : '')).trim();
if (!token) throw new Error('Automatic V3 buyback worker requires internal API authorization.');
const retryAt = new Map();
const lifecycle = createWorkerLifecycle({ name:'v3-buyback-worker' });
recordWorkerCycle('buyback-worker','starting');
const shouldRun = createTradeWakePoll({intervalMs:60_000});

async function request(path, method = 'GET') {
  lifecycle.assertRunning();
  try {
    const response = await fetch(new URL(path, endpoint), { method,
      headers:{ authorization:`Bearer ${token}`, origin,
        ...(method === 'POST' ? { 'content-type':'application/json' } : {}) },
      ...(method === 'POST' ? { body:'{}' } : {}),signal:AbortSignal.timeout(90_000) });
    const result = await response.json();
    return { status:response.status, result };
  } catch (error) {
    throw new Error(`${method} ${path.split('?')[0]}: ${String(error.message || error).slice(0,160)}`,{cause:error});
  }
}

async function tick() {
  if (process.env.FUNDED_V3_BUYBACK_ENABLED !== 'true') return false;
  const { status, result } = await request('/api/buyback/status?wait=worker');
  if (status !== 200 || result.cluster !== 'devnet') throw new Error('Buyback status unavailable.');
  const pending = Array.isArray(result.pending) ? result.pending : [];
  let attemptFailed = false;
  for (const row of pending) {
    lifecycle.assertRunning();
    if(result.priceSignerReady===false && row.status!=='verification-pending')continue;
    const sourceKey=`${row.mint}:${row.sourceCollectionSignature}`;
    if (!shouldAttemptV3Buyback(row, { triggerReached:result.dashboard?.triggerReached,
      retryAt:retryAt.get(sourceKey) || 0 })) continue;
    const path = `/api/tokens/${row.mint}/v3-buyback/${row.sourceCollectionSignature}`;
    let executed;
    try { executed = await request(path, 'POST'); }
    catch (error) {
      attemptFailed = true;
      retryAt.set(sourceKey,Date.now()+10*60_000);
      console.error(JSON.stringify({event:'v3_buyback_attempt_error',mint:row.mint,
        source:row.sourceCollectionSignature,reason:String(error.message || error).slice(0,240),
        outcome:'unknown-reconcile-before-retry'}));
      continue;
    }
    const proof=executed.result;
    const finalized=executed.status===200&&proof?.status==='finalized'&&proof.finalized===true
      &&proof.balanceDeltaVerified===true&&proof.burnInstructionVerified===true&&Boolean(proof.signature);
    const paused=executed.status===200&&proof?.status==='paused';
    if (finalized) retryAt.delete(sourceKey);
    else {
      attemptFailed = true;
      if (executed.status !== 503) retryAt.set(sourceKey,Date.now()+10*60_000);
    }
    console.log(JSON.stringify({ event:'v3_buyback_attempt', mint:row.mint,
      source:row.sourceCollectionSignature,status:executed.status,
      signature:finalized ? proof.signature : null,
      reason:finalized ? null : String(proof?.reason || proof?.error || 'Execution unavailable').slice(0,160),
      outcome:finalized ? 'finalized' : paused ? 'paused' : 'pending-or-blocked' }));
  }
  return !attemptFailed && result.dashboard?.status === 'verified'
    && result.dashboard?.unindexedStatus === 'verified';
}

try {
await lifecycle.wait(10_000);
while (!lifecycle.stopped) {
  if(!await shouldRun(async()=>{
    const response=await request('/api/automation/wakeup');
    if(response.status!==200)throw new Error('Wake-up state unavailable.');
    return response.result;
  })) {await lifecycle.wait(5000);continue;}
  let heartbeat = 'failed';
  try { heartbeat = await tick() ? 'ready' : 'degraded'; }
  catch (error) { if (!(error instanceof WorkerStoppingError)) console.error(JSON.stringify({ event:'v3_buyback_worker_error',
    reason:String(error.message || error).slice(0,240) })); }
  if (lifecycle.stopped) break;
  try {
    const reported = await request(`/api/buyback/worker-heartbeat?status=${heartbeat}`, 'POST');
    if (reported.status !== 200 || reported.result?.recorded !== true)
      throw new Error('Buyback worker heartbeat was not recorded.');
    recordWorkerCycle('buyback-worker',heartbeat === 'failed' ? 'failed' : 'completed',heartbeat);
  }
  catch (error) { recordWorkerCycle('buyback-worker','failed'); console.error(JSON.stringify({ event:'v3_buyback_worker_heartbeat_error',
    reason:String(error.message || error).slice(0,240) })); }
  await lifecycle.wait(5000);
}
} finally { lifecycle.dispose(); }
