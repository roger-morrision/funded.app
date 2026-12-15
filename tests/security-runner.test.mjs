import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const runner = fileURLToPath(new URL('../scripts/security-tests.mjs', import.meta.url));
async function fixture(t, source, { required = ['required rejection'], files = null,
  layer, layers, sources = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'security-gate-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  await mkdir(join(root, 'config'));
  await writeFile(join(root, 'case.test.mjs'), source);
  for (const [path, text] of Object.entries(sources)) await writeFile(join(root, path), text);
  await writeFile(join(root, 'config', 'inventory.json'), JSON.stringify({ schemaVersion:1,
    files:files || [{ path:'case.test.mjs', requiredTests:required }] }));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const args = [runner, '--root', root, '--inventory', 'config/inventory.json'];
  if (layers !== undefined) {
    await writeFile(join(root, 'config', 'layers.json'), JSON.stringify(layers));
    args.push('--layers', 'config/layers.json');
  }
  if (layer !== undefined) args.push('--layer', layer);
  const child = spawnSync(process.execPath, args,
    { encoding:'utf8', env, timeout:20_000 });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.ok(child.stdout.startsWith('{'), 'Runner did not return JSON: '+child.stderr);
  const report = JSON.parse(child.stdout);
  t.diagnostic(JSON.stringify({ securityGateFixture:t.name, exitCode:child.status,
    counts:report.counts, required:report.required, requiredPassed:report.requiredPassed,
    nodeCounts:report.nodeSummary?.counts || null }));
  return { code:child.status, report };
}
const selections = [{}, { layer:'unit', layers:{ schemaVersion:1, layers:{ 'case.test.mjs':'unit' } } }];

test('security gate accepts actual required passing cases with exact counts', async t => {
  const { code, report } = await fixture(t, "import test from 'node:test'; test('required rejection',()=>{});");
  assert.equal(code, 0); assert.equal(report.success, true);
  assert.deepEqual(report.counts, { tests:1, passed:1, failed:0, skipped:0, todo:0 });
  assert.equal(report.requiredPassed, 1);
});
test('security gate fails zero file discovery', async t => {
  const { code, report } = await fixture(t, '', { files:[] });
  assert.equal(code, 1); assert.equal(report.counts.tests, 0);
  assert.match(report.errors.join(' '), /zero files/);
});
test('security gate fails an empty module despite Node file-wrapper success', async t => {
  const { code, report } = await fixture(t, '// No tests registered.');
  assert.equal(code, 1); assert.equal(report.nodeSummary.success, true);
  assert.equal(report.counts.tests, 0); assert.equal(report.requiredPassed, 0);
});
test('security gate fails all-skipped required coverage', async t => {
  for (const selection of selections) {
  const { code, report } = await fixture(t, "import test from 'node:test'; test.skip('required rejection',()=>{});", selection);
  assert.equal(code, 1); assert.equal(report.counts.skipped, 1); assert.equal(report.requiredPassed, 0);
  }
});
test('security gate fails a skipped required case even when another case passes', async t => {
  const { code, report } = await fixture(t, "import test from 'node:test'; test.skip('required rejection',()=>{}); test('unrelated pass',()=>{});");
  assert.equal(code, 1); assert.equal(report.counts.passed, 1); assert.equal(report.requiredPassed, 0);
});
test('security gate fails a required TODO case', async t => {
  for (const selection of selections) {
  const { code, report } = await fixture(t, "import test from 'node:test'; test.todo('required rejection');", selection);
  assert.equal(code, 1); assert.equal(report.counts.todo, 1); assert.equal(report.requiredPassed, 0);
  }
});
test('security gate fails an actual failing case', async t => {
  for (const selection of selections) {
  const { code, report } = await fixture(t, "import test from 'node:test'; test('required rejection',()=>{throw Error('expected fixture failure')});", selection);
  assert.equal(code, 1); assert.equal(report.counts.failed, 1); assert.equal(report.nodeSummary.success, false);
  }
});
test('security gate fails a missing required name despite another passing test', async t => {
  for (const selection of selections) {
  const { code, report } = await fixture(t, "import test from 'node:test'; test('other name',()=>{});", selection);
  assert.equal(code, 1); assert.equal(report.counts.passed, 1); assert.equal(report.requiredPassed, 0);
  }
});
test('security gate fails a missing inventory file', async t => {
  const { code, report } = await fixture(t, '', { files:[{ path:'missing.test.mjs', requiredTests:['required rejection'] }] });
  assert.equal(code, 1); assert.equal(report.counts.tests, 0); assert.equal(report.success, false);
});

test('security layers execute a disjoint partition and all retains the complete gate', async t => {
  const kinds = ['unit', 'integration', 'browser', 'source'];
  const files = kinds.map((kind, i) => ({ path:i ? kind+'.test.mjs' : 'case.test.mjs', requiredTests:[kind+' case'] }));
  const layers = { schemaVersion:1, layers:Object.fromEntries(files.map((file, i) => [file.path, kinds[i]])) };
  const sources = Object.fromEntries(files.map((file, i) => [file.path, `import test from 'node:test'; test('${kinds[i]} case',()=>{});`]));
  const union = [];
  for (const layer of [...kinds, 'all']) {
    const { code, report } = await fixture(t, sources['case.test.mjs'], { files, sources, layers, layer });
    assert.equal(code, 0, JSON.stringify(report.errors));
    assert.equal(report.layer, layer); assert.equal(report.required, layer === 'all' ? 4 : 1);
    if (layer === 'all') assert.deepEqual(report.cases.map(row => row.name).sort(), union.sort());
    else { assert.deepEqual(report.cases.map(row => row.name), [layer+' case']); union.push(layer+' case'); }
  }
});

test('security layers reject incomplete invalid and empty selections before execution', async t => {
  const valid = { schemaVersion:1, layers:{ 'case.test.mjs':'unit' } };
  const scenarios = [
    { layer:'unknown', layers:valid },
    { layer:'integration', layers:valid },
    { layer:'all', layers:{ schemaVersion:2, layers:valid.layers } },
    { layer:'all', layers:{ schemaVersion:1, layers:{} } },
    { layer:'all', layers:{ schemaVersion:1, layers:{ ...valid.layers, 'extra.test.mjs':'source' } } },
    { layer:'all', layers:{ schemaVersion:1, layers:{ 'case.test.mjs':'unknown' } } },
    { layer:'all', layers:{ schemaVersion:1, layers:[] } },
    { layer:'all' },
  ];
  for (const scenario of scenarios) {
    const { code, report } = await fixture(t, "throw Error('TEST_MUST_NOT_EXECUTE');", scenario);
    assert.equal(code, 1); assert.equal(report.success, false); assert.equal(report.counts.tests, 0);
    assert.ok(report.errors.length > 0); assert.ok(!report.errors.join(' ').includes('TEST_MUST_NOT_EXECUTE'));
  }
});
