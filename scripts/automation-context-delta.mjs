#!/usr/bin/env node
// Observes queue changes only. Never treats cached context as execution evidence.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const cache = new URL('docs/qa-dev-loop/automation-context-cache.json', root);
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--record')) {
  throw new Error('Usage: node scripts/automation-context-delta.mjs [--record]');
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const summary = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('scripts/automation-context-summary.mjs', root))], {
  encoding: 'utf8', maxBuffer: 64 * 1024
}));
if (summary.truncated) throw new Error('Summary exceeded its limit; inspect selected fields directly.');
const issueDocument = JSON.parse(await readFile(new URL('docs/qa-dev-loop/issues.json', root), 'utf8'));
if (!Array.isArray(issueDocument.issues)) throw new Error('Unexpected issue schema.');
const issueHashes = Object.fromEntries(issueDocument.issues.map(issue => {
  if (typeof issue.id !== 'string' || !issue.id) throw new Error('Issue ID is missing.');
  return [issue.id, digest(issue)];
}));
if (Object.keys(issueHashes).length !== issueDocument.issues.length) throw new Error('Duplicate issue IDs.');
const snapshot = { schemaVersion: 1, observedAt: new Date().toISOString(),
  sources: Object.fromEntries(summary.sources.map(source => [source.path, source.sha256])), issueHashes };
let previous;
try {
  previous = JSON.parse(await readFile(cache, 'utf8'));
  if (previous.schemaVersion !== 1 || !previous.sources || !previous.issueHashes) throw new Error('Unsupported context cache schema.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const changedSources = summary.sources.filter(source => previous?.sources[source.path] !== source.sha256).map(source => source.path);
const changedIds = Object.keys(issueHashes).filter(id => previous?.issueHashes[id] !== issueHashes[id]);
const removedIds = Object.keys(previous?.issueHashes || {}).filter(id => !Object.hasOwn(issueHashes, id));
const output = { contextOnly: true, baseline: previous?.observedAt || null,
  queueChanged: changedSources.length > 0, changedSources,
  changedIssueCount: changedIds.length, changedIssueIds: changedIds.slice(0, 12),
  omittedChangedIssues: Math.max(0, changedIds.length - 12), removedIssueIds: removedIds.slice(0, 12),
  omittedRemovedIssues: Math.max(0, removedIds.length - 12) };
if (changedSources.length) output.summary = summary;
else output.next = 'Reuse your checkpoint for queue context. Check current source/config/runtime and continue actionable work; unchanged queue is not a health or completion result.';
if (args[0] === '--record') {
  // Record only after the agent has consumed this run's context; never auto-advance on reads.
  // Fail if records changed while the summary was being assembled.
  for (const source of summary.sources) {
    const raw = await readFile(new URL(source.path, root));
    if (createHash('sha256').update(raw).digest('hex') !== source.sha256) throw new Error('Queue changed during observation; retry once current writes finish.');
  }
  const temporary = new URL(cache.href + '.' + randomUUID() + '.tmp');
  await writeFile(temporary, JSON.stringify(snapshot) + '\n', { flag: 'wx' });
  await rename(temporary, cache);
  output.recorded = snapshot.observedAt;
}
console.log(JSON.stringify(output));
