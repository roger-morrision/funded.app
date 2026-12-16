#!/usr/bin/env node
// Fail when a tracked file holds a provider credential. Keys belong in .secrets/ (git-ignored);
// a key once committed to this public repository must be rotated, not just deleted.
// Prints file:line and the pattern name, never the value.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Placeholders and environment-variable names (FUNDED_X_FILE) are not credentials.
const PLACEHOLDER = /^(?:[A-Z][A-Z0-9_]+|<[^>]*>|\$\{[^}]*\}|x+|your[-_].*|example.*|placeholder.*|redacted.*|test[-_]?key.*|dummy.*|changeme)$/i;
const PATTERNS = [
  ['provider URL api-key', /[?&](?:api-key|api_key|apikey)=([A-Za-z0-9_-]{16,})/g],
  ['credential field', /["']?(?:[A-Za-z]*(?:api[_-]?key|secret|token|password))["']?\s*[:=]\s*["']([A-Za-z0-9_\-+/=.]{20,})["']/gi],
  ['private key block', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----()/g],
];
// Repository paths that only describe keys (fingerprints, hashes, fixtures).
const ALLOW = [/^config\/devnet-physical-writers\.json$/, /^package-lock\.json$/, /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|wasm)$/i];

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0').filter(f => f && !ALLOW.some(rule => rule.test(f)));
const findings = [];
for (const file of files) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { continue; }
  if (text.length > 2_000_000 || text.includes('\0')) continue;
  for (const [name, pattern] of PATTERNS) {
    // Tests carry synthetic token/password fixtures; provider URLs and key blocks are still checked there.
    if (name === 'credential field' && file.startsWith('tests/')) continue;
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? '';
      if (name !== 'private key block' && (PLACEHOLDER.test(value) || /^[0-9a-f]{64}$/i.test(value) && /sha256|hash|digest/i.test(text.slice(Math.max(0, match.index - 80), match.index)))) continue;
      findings.push(`${file}:${text.slice(0, match.index).split('\n').length}: ${name}`);
    }
  }
}
if (findings.length) {
  console.error(`Tracked files contain credentials (${findings.length}). Move them to .secrets/ and rotate them:`);
  for (const finding of findings.slice(0, 50)) console.error(`  ${finding}`);
  process.exit(1);
}
console.log(`check:committed-secrets ok (${files.length} tracked files)`);
