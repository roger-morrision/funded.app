#!/usr/bin/env node
// Read-only, bounded context for scheduled maintenance. This is not test evidence.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const args = process.argv.slice(2);
let issueId, field, readiness = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--readiness') readiness = true;
  else if (['--issue', '--field'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('--')) {
    if (args[i] === '--issue') issueId = args[++i]; else field = args[++i];
  } else throw new Error('Usage: node scripts/automation-context-summary.mjs [--issue ID | --readiness] [--field KEY]');
}
if ((issueId && readiness) || (field && !issueId && !readiness)) throw new Error('Choose an issue or readiness before selecting a field.');
const paths = ['docs/qa-dev-loop/roadmap.json', 'docs/qa-dev-loop/issues.json'];
const inputs = await Promise.all(paths.map(async path => {
  const raw = await readFile(new URL(path, root));
  return { path, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex'), data: JSON.parse(raw) };
}));
const [roadmap, issueDoc] = inputs.map(input => input.data);
if (!Array.isArray(issueDoc.issues)) throw new Error('Unexpected issues schema; inspect narrowly before proceeding.');
const limit = (value, depth = 0, width = 6, chars = 320) => {
  if (typeof value === 'string') return value.length > chars ? value.slice(0, chars) + '… [truncated]' : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 4) return '[nested content omitted; request a specific field]';
  if (Array.isArray(value)) {
    const items = value.slice(0, width).map(item => limit(item, depth + 1, width, chars));
    if (value.length > width) items.push({ omittedItems: value.length - width });
    return items;
  }
  const pairs = Object.entries(value);
  return { ...Object.fromEntries(pairs.slice(0, width).map(([key, item]) => [key, limit(item, depth + 1, width, chars)])),
    ...(pairs.length > width ? { omittedKeys: pairs.length - width } : {}) };
};
const pick = (obj, keys) => Object.fromEntries(keys.filter(key => obj && Object.hasOwn(obj, key)).map(key => [key, obj[key]]));
const mainnet = roadmap.mainnetReadiness;
let result;
if (issueId || readiness) {
  const selected = issueId ? issueDoc.issues.find(issue => issue.id === issueId) : mainnet;
  if (!selected) throw new Error('Requested issue/readiness was not found.');
  if (field && !Object.hasOwn(selected, field)) throw new Error('Requested field was not found.');
  result = { selection: issueId || 'mainnetReadiness', availableFields: Object.keys(selected).slice(0, 40),
    detail: limit(field ? selected[field] : issueId ? pick(selected, [
      'id', 'priority', 'status', 'title', 'owner', 'reproduction', 'expected',
      'acceptanceCriteria', 'smallestVerification', 'dependency'
    ]) : selected, 0, 12, 900) };
} else {
  const closed = new Set(['closed', 'verified', 'resolved', 'done', 'cancelled', 'canceled']);
  const open = issueDoc.issues.filter(issue => !closed.has(String(issue.status).toLowerCase()));
  const priority = value => /^P\d+$/.test(value || '') ? Number(value.slice(1)) : 99;
  open.sort((a, b) => priority(a.priority) - priority(b.priority) || String(a.id).localeCompare(String(b.id)));
  result = {
    warning: 'Navigation only. Historical records and hashes do not prove current runtime health or release readiness.',
    updatedAt: roadmap.updatedAt,
    mainnet: limit(pick(mainnet, ['decision', 'updatedAt', 'activeImplementationIssueId', 'applicationRevision'])),
    issueCounts: issueDoc.issues.reduce((counts, issue) => {
      const key = String(issue.status || 'unknown'); counts[key] = (counts[key] || 0) + 1; return counts;
    }, {}),
    openIssueCount: open.length,
    shortlist: open.slice(0, 6).map(issue => limit(pick(issue, ['id', 'priority', 'status', 'title', 'owner']))),
    omittedOpenIssues: Math.max(0, open.length - 6),
    nextAction: limit(roadmap.nextUsefulAction)
  };
}
const output = { workspace: fileURLToPath(root), sources: inputs.map(({ data, ...meta }) => meta), ...result };
const serialized = JSON.stringify(output);
console.log(serialized.length <= 12000 ? serialized : JSON.stringify({
  truncated: true, instruction: 'Use --issue ID --field KEY or --readiness --field KEY; inspect omitted requirements before editing or release.',
  excerpt: serialized.slice(0, 10500)
}));

