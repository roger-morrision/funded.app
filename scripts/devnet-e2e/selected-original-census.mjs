// Offline diagnostic only: labels and retained markers do not prove native finality
// or admit a source. No RPC, filesystem, signing, transport or mutation capability.
import { createHash } from 'node:crypto';

const states = new Set(['signed', 'submitted', 'verification-pending', 'reconciliation-pending',
  'retry-pending', 'signing', 'broadcast', 'broadcasting', 'sending', 'executing', 'prepared',
  'preparing', 'processing', 'awaiting-confirmation', 'funding', 'transport-intent', 'transport-pending',
  'wallet-approved', 'awaiting-wallet', 'awaiting-wallet-signature', 'signed-unverified',
  'verified', 'finalized', 'finalized-failed', 'paid', 'unsigned-refused']);
const pending = new Set([...states].filter(state => !['verified', 'finalized', 'finalized-failed', 'paid', 'unsigned-refused'].includes(state)));
const phases = new Set(['automation', 'vault', 'funding', 'reserve', 'cycle', 'payout']);
const pgBuckets = new Set(['collections', 'v3Settlements', 'v3MintAutomationInitializations', 'v3BuybackOrders',
  'v3CommunityFunding', 'v3CreatorRewardFunding', 'v3HolderRewardFunding', 'v3CreatorWalletPayout',
  'v3ReferralPayouts', 'v3OperationsPayout', 'v3XClaims', 'v3TokenBonusSources', 'v3TokenBonusConversions',
  'communityExecutions', 'v3AgencyExecutions', 'v3AgencyPromotions', 'alerts', 'launches']);
const own = (row, key) => Object.prototype.hasOwnProperty.call(row, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const hash = value => createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' && value.length > 0;
function requireThat(condition, message) { if (!condition) throw new Error(message); }
const status = row => row.status ?? row.state;
const safeStatus = value => states.has(value) ? value : value === undefined ? null : 'unrecognized';

export function selectedOriginalCensus({ cluster, mints, pg = {}, reward = { version: 2, schedules: {} } } = {}) {
  requireThat(cluster === 'devnet', 'Selected original census requires explicit Devnet scope.');
  requireThat(Array.isArray(mints) && mints.length > 0 && mints.length <= 3
    && new Set(mints).size === mints.length && mints.every(mint => typeof mint === 'string'
      && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)), 'Bounded selected mint identities required.');
  requireThat(plain(pg) && plain(reward) && [1, 2].includes(reward.version)
    && plain(reward.schedules), 'Plain PG and reward FILE observations required.');
  const records = [], selected = new Set(mints);
  let rowsRead = 0;
  function add(row, location, nested = false) {
    requireThat(plain(row) && (status(row) === undefined || typeof status(row) === 'string'), 'Malformed selected attempt.');
    requireThat(!nested || text(status(row)), 'Malformed selected attempt state.');
    for (const field of ['walletSignedTransaction', 'transactionBase64', 'signedTransaction', 'signature', 'settlementSignature', 'fundingSignature'])
      requireThat(!own(row, field) || row[field] === null || typeof row[field] === 'string', 'Malformed selected original marker.');
    const state = status(row), walletApprovalRecorded = text(row.walletSignedTransaction);
    const fullWireRecorded = text(row.transactionBase64) || text(row.signedTransaction);
    const signatureRecorded = text(row.signature) || text(row.settlementSignature) || text(row.fundingSignature);
    // Recorded flags remain unchecked, even when their identifiers appear consistent.
    // Only the native reconciliation path can establish their validity.
    const verificationMarkersRecorded = state === 'verified' && signatureRecorded && fullWireRecorded
      && plain(row.proof) && row.proof.finalized === true && row.proof.failed === false && row.proof.balanceDeltaVerified === true;
    if (!nested && !pending.has(state) && !walletApprovalRecorded && !fullWireRecorded) return;
    const classification = verificationMarkersRecorded ? 'verification-recorded-unchecked'
      : state === 'verified' ? 'verification-unproven'
      : fullWireRecorded ? 'full-wire-recorded'
      : walletApprovalRecorded ? 'wallet-approved'
      : signatureRecorded ? 'signature-recorded'
      : ['awaiting-wallet', 'awaiting-wallet-signature'].includes(state) ? 'unsigned-wallet-prompt'
      : state === 'unsigned-refused' ? 'unsigned-refused'
      : 'unresolved-intent';
    requireThat(records.length < 100, 'Selected census output bound exhausted.');
    records.push({ ...location, status: safeStatus(state), classification, walletApprovalRecorded,
      fullWireRecorded, signatureRecorded, verificationMarkersRecorded, pendingRecorded: pending.has(state),
      unresolved: !['unsigned-wallet-prompt', 'unsigned-refused'].includes(classification) });
  }
  function journal(container, journalName, location) {
    requireThat(plain(container), 'Malformed selected attempt container.');
    const entries = Object.entries(container);
    requireThat(entries.length <= 128, 'Selected attempt bound exhausted.');
    for (const [phase, attempt] of entries) add(attempt, { ...location, journal: journalName,
      phase: phases.has(phase) ? phase : 'unrecognized', phaseKeyHash: hash(phase) }, true);
  }
  function visit(bucket, rows, store) {
    requireThat(plain(rows), 'Malformed financial bucket.');
    for (const [key, row] of Object.entries(rows)) {
      requireThat(++rowsRead <= 20000, 'Selected census input bound exhausted.');
      requireThat(plain(row), 'Malformed financial row.');
      const mint = [row.mint, row.sourceMint, row.intent?.mint, row.intent?.sourceMint,
        row.xWalletPreFunding?.context?.intent?.mint].find(value => selected.has(value));
      if (!mint || (row.cluster !== undefined && row.cluster !== 'devnet')) continue;
      const location = { store, bucket: store === 'FILE' ? 'schedules' : pgBuckets.has(bucket) ? bucket : 'unrecognized',
        bucketHash: hash(bucket), keyHash: hash(key), mint, outerStatus: safeStatus(status(row)) };
      add(row, { ...location, journal: 'row', phase: null });
      if (own(row, 'xWalletPreFunding')) {
        requireThat(plain(row.xWalletPreFunding), 'Malformed selected prefunding envelope.');
        if (own(row.xWalletPreFunding, 'attempts')) journal(row.xWalletPreFunding.attempts, 'xWalletPreFunding.attempts', location);
      }
      if (own(row, 'xWalletAttempts')) journal(row.xWalletAttempts, 'xWalletAttempts', location);
    }
  }
  for (const [bucket, rows] of Object.entries(pg)) visit(bucket, rows, 'PG');
  visit('schedules', reward.schedules, 'FILE');
  return { scope: 'devnet-selected-recorded-original-markers', nativeVerificationPerformed: false,
    sourceAdmission: false, rowsRead, records };
}
