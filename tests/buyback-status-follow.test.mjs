import test from 'node:test';
import assert from 'node:assert/strict';

// The status page reads only DOM nodes that exist; an empty document is enough here.
globalThis.document ??= { querySelector:() => null, querySelectorAll:() => [], getElementById:() => null,
  createElement:() => ({ append(){}, setAttribute(){}, classList:{ add(){}, toggle(){} }, style:{} }) };
const { createBuybackController } = await import('../src/app/controllers/buyback.js');
const { APP_NET } = await import('../src/features/shared/app-network.js');

const controller = responses => {
  let calls = 0;
  const appState = { buybackNetworkState:{}, renderBuybackDashboard(){}, renderLaunchBurnSelection(){}, apiRequest:async () => {
    const data = responses[Math.min(calls, responses.length - 1)]; calls++;
    return { available:true, data:{ cluster:APP_NET, receipts:[], pending:[], ...data } };
  } };
  Object.assign(appState, createBuybackController(appState));
  return { appState, calls:() => calls };
};

test('a verified custody result stops following a background refresh', async () => {
  const { appState, calls } = controller([{ refreshing:true, dashboard:{ status:'verified', collectedLamports:'0' } }]);
  await appState.loadBuybackNetworkState();
  assert.equal(calls(), 1);
});

test('a placeholder result follows the running scan until it completes', { timeout:10_000 }, async () => {
  const { appState, calls } = controller([{ refreshing:true, dashboard:{ status:'unavailable' } },
    { refreshing:false, dashboard:{ status:'verified', collectedLamports:'0' } }]);
  await appState.loadBuybackNetworkState();
  assert.equal(calls(), 2);
});
