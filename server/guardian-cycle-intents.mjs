// Mainnet guardian cover (owner decision 2026-12-07): before the app creates a reward
// cycle it records the exact cycle it intends to commit in the reward ledger. The
// guardian watcher (server/guardian-watch.mjs) cancels any unpaid on-chain cycle that
// has no matching intent, so a leaked operator key cannot pay out an invented cycle.
export const CYCLE_INTENT_FIELDS = ['vault', 'cycleId', 'root', 'asset', 'totalAmount', 'cutoffAt', 'payoutAt', 'leafCount'];

export function cycleIntent({ cycle, expected }) {
  const intent = { cycle: String(cycle) };
  for (const field of CYCLE_INTENT_FIELDS) {
    if (expected?.[field] === undefined || expected[field] === null) throw new Error(`Cycle intent is missing ${field}.`);
    intent[field] = String(expected[field]);
  }
  return intent;
}

// Records once; a second record for the same cycle must be identical.
export function cycleIntentRecorder(store, { now = () => new Date().toISOString() } = {}) {
  if (typeof store?.transaction !== 'function') throw new Error('Cycle intents need a transactional reward ledger.');
  return async intent => {
    await store.transaction(state => {
      state.guardianCycleIntents ||= {};
      const saved = state.guardianCycleIntents[intent.cycle];
      if (saved) {
        if (CYCLE_INTENT_FIELDS.some(field => saved[field] !== intent[field])) throw new Error('A different intent is already recorded for this cycle.');
        return;
      }
      state.guardianCycleIntents[intent.cycle] = { ...intent, recordedAt: now() };
    });
  };
}

// Returns the list of fields where the on-chain cycle differs from its intent, or null if it matches.
export function intentMismatch(intent, onchain) {
  if (!intent) return ['no-intent'];
  const differs = CYCLE_INTENT_FIELDS.filter(field => String(onchain[field]) !== intent[field]);
  return differs.length ? differs : null;
}
