import {createLatencyMetrics} from '../latency-metrics.mjs';
import { createHash } from 'node:crypto';
import { GLOBAL_TOPICS, liveTopic } from '../../src/lib/live-topics.js';
import {createWorkerLifecycle} from '../worker-lifecycle.mjs';

// Live data hub: keeps public API responses warm in a snapshot cache.
// - A topic refreshes on its interval only while it has demand (a socket
//   subscriber, or an HTTP read in the last two minutes), so an idle site
//   makes no upstream calls.
// - HTTP reads are answered from the snapshot (stale-while-revalidate), so a
//   page never waits for an upstream provider that is slow or rate-limited.
// - Changed snapshots are pushed to subscribed sockets.
// `read(path)` performs the real request (the app's own handler over loopback).
// Shared topics and per-token topics refresh in separate lanes, so a page that opens many
// token topics at once (the Explore table) cannot hold up the shared startup reads.
export function createLiveHub({ read, now = Date.now, onDemand=()=>{}, demandWindowMs = 120_000, tickMs = 1_000, maxTokenTopics = 300, maxConcurrent = 4, maxTokenConcurrent = 4 } = {}) {
  for(const limit of [maxConcurrent,maxTokenConcurrent])
    if(!Number.isInteger(limit)||limit<1||limit>16)throw Error('Invalid live refresh concurrency.');
  const snapshots = new Map(); // path -> { body, etag, at, status }
  const topics = new Map();    // path -> { topic, subscribers:Set, demandAt, refreshing:Promise|null, failures }
  let timer = null;
  const worker = createWorkerLifecycle({name:'live-hub',group:'maintenance'});
  const latency=createLatencyMetrics();
  const lane=limit=>({limit,active:0,waiting:[]});
  const lanes={global:lane(maxConcurrent),token:lane(maxTokenConcurrent)};
  const acquire=pool=>pool.active<pool.limit?(pool.active++,Promise.resolve(true)):new Promise(resolve=>pool.waiting.push(resolve));
  const release=pool=>{const next=pool.waiting.shift();if(next)next(true);else pool.active--;};

  const entry = path => {
    if (worker.stopped) return null;
    let row = topics.get(path);
    if (!row) {
      const topic = liveTopic(path);
      if (!topic) return null;
      if (!topic.global && [...topics.values()].filter(item => !item.topic.global).length >= maxTokenTopics) return null;
      row = { topic, subscribers: new Set(), demandAt: 0, refreshing: null, failures: 0, attemptedAt: -Infinity, dirty:0 };
      topics.set(path, row);
      if(!topic.global)onDemand(path.split('/')[3]);
    }
    return row;
  };

  async function refresh(path) {
    const row = entry(path);
    if (!row) return null;
    if (row.refreshing) return row.refreshing;
    const pool=row.topic.global?lanes.global:lanes.token;
    row.refreshing = worker.run(async () => {
      const queuedAt=now();
      const acquired=await acquire(pool);
      if(!acquired || worker.stopped) {
        if(acquired)release(pool);
        row.refreshing=null;
        return null;
      }
      latency.observe('queueWait',now()-queuedAt);
      const started=now();row.attemptedAt=started;
      const version=row.dirty;
      const triggeredAt=row.triggeredAt||null;
      try {
        const { status, body, freshness } = await read(path);
        if (status !== 200 || typeof body !== 'string') throw Object.assign(new Error(`status ${status}`), { status, body });
        const etag = createHash('sha1').update(body).digest('base64url').slice(0, 16);
        const previous = snapshots.get(path);
        snapshots.set(path, { body, etag, at: now(), status, ...(freshness?{freshness}:{}),triggeredAt });
        if(row.dirty===version)row.triggeredAt=null;
        row.failures = 0;
        row.failureResponse=null;
        // Changed data is pushed in full; unchanged data only confirms it is still current.
        const unchanged = previous?.etag === etag;
        if(!worker.stopped)for (const listener of row.subscribers) { try { listener(path, snapshots.get(path), { unchanged }); } catch {} }
        return snapshots.get(path);
      } catch(error) {
        row.failures = Math.min(row.failures + 1, 6);
        row.failureResponse={status:Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:503,
          body:typeof error.body==='string'?error.body:JSON.stringify({error:'Live snapshot is temporarily unavailable.',refreshing:true})};
        return snapshots.get(path) || null;
      } finally {
        latency.observe('refresh',now()-started);release(pool);row.refreshing = null;
        if(!worker.stopped&&row.dirty!==version&&wanted(row))queueMicrotask(()=>{if(!row.refreshing)void refresh(path);});
      }
    }).catch(() => null);
    return row.refreshing;
  }

  // Failing topics back off (2x interval per failure, up to 64x) instead of retrying every tick.
  const due = (path, row) => {
    const snap = snapshots.get(path);
    const wait = row.topic.intervalMs * 2 ** row.failures;
    return now() - (row.failures ? row.attemptedAt : snap?.at ?? -Infinity) >= wait;
  };
  const wanted = row => row.subscribers.size > 0 || now() - row.demandAt < demandWindowMs;

  function tick() {
    for (const [path, row] of topics) {
      if (!wanted(row)) { if (!row.topic.global && !row.subscribers.size) { topics.delete(path); snapshots.delete(path); } continue; }
      if (!row.refreshing && due(path, row)) void refresh(path);
    }
  }

  return {
    start() { if (!timer) { timer = worker.interval(tick,tickMs); timer?.unref?.(); } },
    stop() {
      worker.stop();
      for(const pool of Object.values(lanes))for(const ready of pool.waiting.splice(0))ready(false);
    },
    drain:worker.drain,
    // Snapshot for an HTTP read: fresh within the interval, or stale (up to 4x) while a refresh runs.
    lookup(path) {
      const row = entry(path);
      if (!row) return null;
      row.demandAt = now();
      const snap = snapshots.get(path);
      if (!snap) return null;
      const age = now() - snap.at;
      if (age < row.topic.intervalMs) return { ...snap, state: 'fresh' };
      if (age < row.topic.intervalMs * 4) { if (!row.refreshing && due(path,row)) void refresh(path); return { ...snap, state: 'stale' }; }
      return null;
    },
    async load(path,{waitMs=1500}={}) {
      const row=entry(path);if(!row)return null;row.demandAt=now();
      if(!due(path,row)&&!row.refreshing)return row.failureResponse||null;
      let timeout;
      const snap=await Promise.race([refresh(path),new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),waitMs);})]).finally(()=>clearTimeout(timeout));
      return snap&&now()-snap.at<row.topic.intervalMs*4?{...snap,state:now()-snap.at<row.topic.intervalMs?'fresh':'stale'}:row.failureResponse||null;
    },
    refreshDemanded(path,triggeredAt) {const row=topics.get(path);if(!worker.stopped&&row&&wanted(row)){row.dirty++;if(Number.isFinite(triggeredAt))row.triggeredAt=triggeredAt;if(!row.refreshing)void refresh(path);}},
    // Re-read a topic now (after a write that changes it), instead of waiting for its interval.
    refreshNow(path) { const row = entry(path); if (row){row.dirty++;if(!row.refreshing)void refresh(path);} },
    // A handler response for a topic path (cache miss) seeds the snapshot.
    remember(path, body) {
      const row = entry(path);
      if (!row || typeof body !== 'string') return;
      row.demandAt = now();
      snapshots.set(path, { body, etag: createHash('sha1').update(body).digest('base64url').slice(0, 16), at: now(), status: 200 });
    },
    subscribe(path, listener) {
      const row = entry(path);
      if (!row) return null;
      row.subscribers.add(listener);
      row.demandAt = now();
      if (due(path,row)) void refresh(path);
      return () => { row.subscribers.delete(listener); row.demandAt = now(); };
    },
    snapshot: path => snapshots.get(path) || null,
    demandedMints:()=>[...new Set([...topics.values()].filter(row=>!row.topic.global&&wanted(row)).map(row=>row.topic.path.split('/')[3]))],
    intervalOf: path => liveTopic(path)?.intervalMs ?? null,
    // Startup snapshot of the shared reads: waits briefly for cold topics, then returns what is ready.
    async boot({ waitMs = 1_500 } = {}) {
      const paths = GLOBAL_TOPICS.filter(topic => topic.boot !== false).map(topic => topic.path);
      for (const path of paths) { const row = entry(path); if (row) row.demandAt = now(); }
      const cold = paths.filter(path => !snapshots.get(path) || now() - snapshots.get(path).at >= liveTopic(path).intervalMs * 4);
      if (cold.length && !worker.stopped) {
        let timeout;
        await Promise.race([Promise.allSettled(cold.map(refresh)),new Promise(done => { timeout=setTimeout(done,waitMs); })])
          .finally(()=>clearTimeout(timeout));
      }
      const entries = {};
      for (const path of paths) {
        const snap = snapshots.get(path);
        if (snap && now() - snap.at < liveTopic(path).intervalMs * 4) entries[path] = { at: snap.at, maxAgeMs: liveTopic(path).intervalMs * 2, body: snap.body };
      }
      return { serverTime: now(), entries };
    },
    stats: () => ({ topics: topics.size, snapshots: snapshots.size, activeRefreshes:lanes.global.active+lanes.token.active,
      queuedRefreshes:lanes.global.waiting.length+lanes.token.waiting.length,
      lanes:{global:{active:lanes.global.active,queued:lanes.global.waiting.length},token:{active:lanes.token.active,queued:lanes.token.waiting.length}},
      latency:latency.snapshot(),oldestSnapshotAgeMs:Math.max(0,...[...snapshots.values()].map(row=>now()-row.at)),
      sourceFreshness:{knownSnapshots:[...snapshots.values()].filter(row=>Number.isFinite(row.freshness?.observedAt)).length,
        oldestSourceAgeMs:Math.max(0,...[...snapshots.values()].filter(row=>Number.isFinite(row.freshness?.observedAt)).map(row=>now()-row.freshness.observedAt))},
      subscribed: [...topics.values()].filter(row => row.subscribers.size).length }),
  };
}
