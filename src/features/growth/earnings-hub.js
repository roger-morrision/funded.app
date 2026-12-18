// The Rewards page overview: totals in a sidebar and one card per reward category.
// Wallet receipts and X account payments stay scoped to their own identities there.
import { mountRewardsOverview } from '../rewards/overview.js';

export function mountEarningsHub(app, document = globalThis.document) {
  return mountRewardsOverview(app, document);
}
