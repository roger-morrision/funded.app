import {sellReviewFixture} from './token-sell-review-fixture.mjs';
import {createPayoutFixture} from './reward-payout-fixture-core.mjs';
export {PAYOUT_ASSETS} from './reward-payout-fixture-core.mjs';

// Historical Mainnet evidence stays pinned in its original review fixture.
export function historicalPayoutFixture(options={}){return createPayoutFixture(sellReviewFixture(),options);}
