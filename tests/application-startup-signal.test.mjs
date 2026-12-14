import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on, once} from 'node:events';
import {fileURLToPath} from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/application-startup-signal.mjs', import.meta.url));

for (const mode of ['initial-prune', 'pre-listener-failure', 'bind-replay']) {
  test(`application startup handles SIGTERM during ${mode}`, {timeout: 10_000}, async t => {
    const child = spawn(process.execPath, [fixture, mode], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
    const exited = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    });
    const messages = on(child, 'message', {close: ['disconnect'], signal: AbortSignal.timeout(8000)});
    const next = async () => (await messages.next()).value?.[0];
    if (mode !== 'bind-replay') {
      assert.equal(await next(), 'write-held');
      if (mode === 'pre-listener-failure') assert.equal(await next(), 'rollback-entered');
      for (const signal of ['SIGTERM', 'SIGINT']) {
        if (process.platform === 'win32') child.send({signal});
        else child.kill(signal);
        assert.deepEqual(await next(), {signal, events: ['write-held'], sealed: true, claimSealed: false});
      }
      child.send({release: true});
      assert.equal(await next(), 'write-finished');
    }
    assert.equal(await next(), 'pool-closed');
    assert.equal(await next(), 'core-closed');
    assert.equal(await next(), mode === 'pre-listener-failure' ? 'original-error' : 'clean-exit');
    assert.deepEqual(await exited, [0, null]);
  });
}
