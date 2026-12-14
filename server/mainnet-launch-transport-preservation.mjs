import assert from 'node:assert/strict';
import {exactLaunchObject, mainnetLaunchDigest} from './mainnet-launch-admission.mjs';

// Called inside the actual owned PostgreSQL transaction before COMMIT. A send
// reservation is consumed even when no network acknowledgement was received.
export function preserveMainnetLaunchTransport(prior, row) {
  const previous = prior?.transport, current = row.transport;
  if (current === undefined) {
    assert(previous === undefined, 'Original transport reservation cannot be deleted.');
    return;
  }
  exactLaunchObject(current, ['version', 'reservationId', 'signedWireSha256', 'signature', 'approvalHash', 'policyHash', 'createdAt', 'status']);
  assert(current.version === 1 && ['reserved', 'submitted', 'uncertain'].includes(current.status));
  assert(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(current.reservationId));
  for (const key of ['signedWireSha256', 'approvalHash', 'policyHash']) assert(typeof current[key] === 'string' && /^[a-f0-9]{64}$/.test(current[key]));
  assert(typeof row.transactionBase64 === 'string' && current.signedWireSha256 === row.signedWireSha256 && current.signedWireSha256 === mainnetLaunchDigest(Buffer.from(row.transactionBase64, 'base64')) && current.signature === row.signature, 'Transport reservation differs from the retained signed original.');
  const created = Date.parse(current.createdAt);
  assert(Number.isFinite(created) && new Date(created).toISOString() === current.createdAt && created >= Date.parse(row.proposal.intent.createdAt) && created < Date.parse(row.proposal.intent.expiresAt), 'Transport reservation was created outside the original lifetime.');
  if (previous === undefined) {
    assert.equal(current.status, 'reserved', 'A transport outcome requires its original reservation.');
    return;
  }
  const {status: before, ...original} = previous, {status: after, ...retained} = current;
  assert.equal(mainnetLaunchDigest(original), mainnetLaunchDigest(retained), 'Original transport reservation identity cannot be replaced.');
  assert(before === after || before === 'reserved' && ['submitted', 'uncertain'].includes(after), 'Original transport outcome cannot be reopened.');
}
