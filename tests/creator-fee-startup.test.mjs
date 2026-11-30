import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppRuntime, initializeAppState } from '../src/app/runtime.js';
import { appStateSchema } from '../src/app/state-schema.js';
import { initializeCreatorFeeState, initializeCreatorFees } from '../src/app/startup/creator-fees.js';
import { createCreatorFeesController } from '../src/app/controllers/creator-fees.js';
import { createPaymentHistoryLoader } from '../src/features/payments/history-loader.js';
import { initializeInitialState } from '../src/app/startup/initial-state.js';
import { createTokenCardsController } from '../src/app/controllers/token-cards.js';

test('fast verified registry rendering can read coin identity before wallet restoration finishes', () => {
  const app = createAppRuntime({ EXPLORE_CLUSTER: 'devnet' }, appStateSchema);
  initializeInitialState(app);
  assert.equal(app.coinActivity.status, 'loading');
  assert.doesNotThrow(() => createTokenCardsController(app).renderCoinRegistryIdentity(null));
});

test('fast payment history can render coin state before navigation and initial asset rendering', async () => {
  let summaries = 0;
  let assetRenders = 0;
  const app = createAppRuntime({
    EXPLORE_CLUSTER: 'devnet',
    apiRequest: async () => ({ available: true, data: { cluster: 'devnet', verifiedPayouts: [] } }),
    renderVerifiedReceiptEvidence() {},
    getCoinMintAddress: () => null,
    renderExploreAssets: () => { assetRenders++; },
    renderCoinSummaryView(state) {
      assert.equal(state.coinSummaryLaunch, null);
      assert.equal(state.coinSummaryLedgerMint, null);
      assert.equal(state.currentCoinFeeOverview, null);
      assert.equal(state.coinMarketActivity.status, 'loading');
      assert.ok(Number.isNaN(state.coinSolUsdValues.spot));
      summaries++;
    },
  }, appStateSchema);
  initializeAppState(app, 'paymentHistoryEvidence', null);
  initializeAppState(app, 'coinSolUsdPrice', null);
  Object.assign(app, createCreatorFeesController(app));
  initializeCreatorFeeState(app);
  await createPaymentHistoryLoader(app)();
  assert.equal(summaries, 1);
  assert.equal(assetRenders, 0);
  initializeCreatorFees(app);
  assert.equal(assetRenders, 1);
});
