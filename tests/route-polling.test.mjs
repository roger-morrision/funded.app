import test from 'node:test';
import assert from 'node:assert/strict';
import {createRoutePoller} from '../route-polling.js';

function setup({route = 'home', interval = 60_000, key} = {}) {
  let clock = 0, runs = 0, current = route;
  const document = new EventTarget(); document.hidden = false;
  const window = new EventTarget();
  const poller = createRoutePoller({run: async () => { runs++; }, active: () => current === 'home',
    intervalMs: interval, key, document, window, now: () => clock});
  return {poller, window, runs: () => runs, go(next) { current = next; window.dispatchEvent(new Event('hashchange')); },
    tick: ms => { clock += ms; }};
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('returning to a page within the interval keeps its fresh data', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const page = setup();
  page.go('home'); t.mock.timers.tick(0); await settle();
  assert.equal(page.runs(), 1, 'first visit loads');
  page.go('portfolio'); page.tick(5_000); page.go('home'); t.mock.timers.tick(0); await settle();
  assert.equal(page.runs(), 1, 'a quick return does not reload');
  page.poller.stop();
});

test('returning after the interval loads again, and refresh() always loads', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const page = setup();
  page.go('home'); t.mock.timers.tick(0); await settle();
  page.go('portfolio'); page.tick(61_000); page.go('home'); t.mock.timers.tick(0); await settle();
  assert.equal(page.runs(), 2);
  page.poller.refresh(); t.mock.timers.tick(0); await settle();
  assert.equal(page.runs(), 3);
  page.poller.stop();
});

test('a new key, such as another wallet, loads even when data is fresh', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let wallet = 'A';
  const page = setup({key: () => wallet});
  page.go('home'); t.mock.timers.tick(0); await settle();
  page.go('portfolio'); wallet = 'B'; page.go('home'); t.mock.timers.tick(0); await settle();
  assert.equal(page.runs(), 2);
  page.poller.stop();
});
