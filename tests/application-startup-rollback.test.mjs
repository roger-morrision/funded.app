import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);
const fixture = fileURLToPath(new URL('./fixtures/application-startup-rollback.mjs', import.meta.url));

for (const mode of ['invalid-proxy', 'occupied-port']) {
  test(`application startup rolls back owned work and stores after ${mode}`, async () => {
    const {stdout} = await run(process.execPath, [fixture, mode], {timeout: 15_000});
    assert.match(stdout, /startup rollback confirmed/);
  });
}
