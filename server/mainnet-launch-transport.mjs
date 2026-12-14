import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PublicKey, VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {requireMainnetLaunchAdmission, mainnetLaunchDigest, exactLaunchObject, launchLamports} from './mainnet-launch-admission.mjs';
import {requireMainnetLaunchPostgres} from './mainnet-launch-postgres.mjs';
import {reconstructPreparedMainnetLaunch} from './mainnet-launch-preparation.mjs';
import {assembleMainnetLaunchSignatures} from './mainnet-launch-signatures.mjs';
import {archiveSignedMainnetLaunch} from './mainnet-launch-registration.mjs';
import {readMainnetLaunchContext} from './mainnet-launch-context.mjs';
import {verifyMainnetLaunchAccounts, launchAccountInfo} from './mainnet-launch-accounts.mjs';
import {verifyPublishedMetadata} from './metadata-publication.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

// Operational approval is server-owned input, never request data. This additional
// per-original approval cannot substitute for the actual committed release.
export function requireMainnetLaunchTransportAdmission({deployment, env = process.env, approval, original, now = Date.now}) {
  const admission = requireMainnetLaunchAdmission({deployment, env, operation: 'register'});
  const policy = admission.release.mainnetLaunchTransportPolicy;
  exactLaunchObject(policy, ['schemaVersion', 'cluster', 'mode', 'maximumNetworkFeeLamports']);
  assert(policy.schemaVersion === 1 && policy.cluster === 'mainnet-beta' && policy.mode === 'exact-original-single-send');
  assert(launchLamports(policy.maximumNetworkFeeLamports) <= BigInt(admission.policy.maximumNetworkFeeLamports));
  assert.equal(admission.release.independentReview.mainnetLaunchTransportPolicySha256, mainnetLaunchDigest(policy), 'Separate committed transport-policy review is required.');
  exactLaunchObject(original, ['mint', 'intentHash', 'proposalHash', 'signedWireSha256', 'expiresAt']);
  assert.equal(new PublicKey(original.mint).toBase58(), original.mint);
  for (const key of ['intentHash', 'proposalHash', 'signedWireSha256']) assert(/^[a-f0-9]{64}$/.test(original[key]));
  exactLaunchObject(approval, ['schemaVersion', 'cluster', 'status', 'reference', 'runtimeSourceRevision', 'launchAdmissionHash', 'transportPolicyHash', ...Object.keys(original), 'digest']);
  assert(approval.schemaVersion === 1 && approval.cluster === 'mainnet-beta' && approval.status === 'approved');
  assert(typeof approval.reference === 'string' && approval.reference.trim() && !/REPLACE|PLACEHOLDER/i.test(approval.reference));
  assert.equal(approval.runtimeSourceRevision, admission.runtimeSourceRevision);
  assert.equal(approval.launchAdmissionHash, admission.admissionHash);
  assert.equal(approval.transportPolicyHash, mainnetLaunchDigest(policy));
  for (const [key, value] of Object.entries(original)) assert.equal(approval[key], value, 'Transport approval differs from the saved original.');
  const {digest, ...body} = approval;
  assert.equal(digest, mainnetLaunchDigest(body), 'Exact transport operational approval is required.');
  const expires = Date.parse(original.expiresAt), time = now();
  assert(Number.isSafeInteger(time) && Number.isFinite(expires) && new Date(expires).toISOString() === original.expiresAt && time < expires, 'Original transport approval expired.');
  return {...admission, transportPolicy: policy};
}

const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v));
const withoutSlots = context => ({...context, slot: 0, assetRevisionContextSlot: 0});
const safe = value => {assert(Number.isSafeInteger(value) && value >= 0); return BigInt(value);};
const result = (signature, status = 'reconciliation-only') => ({status, signature, financialAcceptance: false, activationAuthorized: false, replacementAllowed: false});

function requireTime(proposal, started, now) {
  const at = now(), created = Date.parse(proposal.intent.createdAt), expires = Date.parse(proposal.intent.expiresAt);
  assert(Number.isSafeInteger(at) && at >= started && at >= created && at - started < 30000 && expires > created && expires - created <= 30000 && at < expires, 'Original transport lifetime expired.');
}

async function freshContext(options, proposal, started) {
  const {connection, store, env, admission, now} = options;
  requireTime(proposal, started, now);
  const context = plain(await readMainnetLaunchContext({connection, store, env, release: admission.release}));
  assert(context.slot >= proposal.context.slot && context.assetRevisionContextSlot >= proposal.context.assetRevisionContextSlot);
  assert.equal(mainnetLaunchDigest(withoutSlots(context)), mainnetLaunchDigest(withoutSlots(proposal.context)), 'Current program policy assets or custody differ from the original.');
  requireTime(proposal, started, now);
  return context;
}

async function freshLifetime(options, proposal, minimum, started) {
  const {connection, now} = options;
  const valid = await connection.isBlockhashValid(proposal.lifetime.blockhash, {commitment: 'confirmed', minContextSlot: minimum});
  const height = await connection.getBlockHeight({commitment: 'confirmed', minContextSlot: minimum});
  assert(valid?.value === true && valid.context?.slot >= minimum && Number.isSafeInteger(height) && height >= 0 && proposal.lifetime.lastValidBlockHeight - height >= 40, 'Original blockhash is invalid expired or near expiry.');
  requireTime(proposal, started, now);
}

async function observedOriginal(connection, signature, minimum) {
  const status = await connection.getSignatureStatuses([signature], {searchTransactionHistory: true});
  assert(status?.context?.slot >= minimum && Array.isArray(status.value) && status.value.length === 1, 'Fresh original signature status is unavailable.');
  return status.value[0] !== null;
}

async function preflight(options, proposal, transaction, started) {
  const {connection, store, admission, now} = options;
  const context = await freshContext(options, proposal, started);
  const [state, metadata] = await Promise.all([store.read(), store.readMetadata(proposal.terms.mint)]);
  assert.equal(mainnetLaunchDigest(metadata), proposal.metadataHash, 'Original metadata changed.');
  assert.equal(mainnetLaunchDigest(state.launchServiceQuotes?.[proposal.terms.serviceQuoteId]), mainnetLaunchDigest(proposal.serviceQuote), 'Original service quote changed.');
  const lease = state.launchSymbolReservations?.['mainnet-beta:' + proposal.terms.symbol];
  assert(!state.launches?.[proposal.terms.mint] && lease?.mint === proposal.terms.mint && lease.creatorWallet === proposal.terms.creator && !lease.registered && lease.expiresAt > now() + 300000 && Date.parse(proposal.serviceQuote.expiresAt) > now() + 60000, 'Original launch reservation or quote expired.');
  await verifyPublishedMetadata(metadata);
  const addresses = Object.values(proposal.addresses), minimum = Math.max(context.assetRevisionContextSlot, proposal.lifetime.minContextSlot);
  const before = await connection.getMultipleAccountsInfoAndContext(addresses.map(address => new PublicKey(address)), {commitment: 'confirmed', minContextSlot: minimum});
  assert(before.context?.slot >= minimum && before.value?.length === addresses.length);
  const beforeMap = new Map(Object.keys(proposal.addresses).map((name, i) => [name, before.value[i]]));
  for (const name of ['mint', 'router', 'policy', 'reserve']) assert(!beforeMap.get(name), 'Original launch account already exists; reconcile original.');
  assert(Boolean(beforeMap.get('vault')) !== proposal.initializeVault, 'Original vault initialization state changed.');
  const fee = await connection.getFeeForMessage(transaction.message, 'confirmed');
  assert(fee.context?.slot >= before.context.slot && safe(fee.value) > 0n && safe(fee.value) <= BigInt(admission.transportPolicy.maximumNetworkFeeLamports), 'Original current network fee exceeds its reviewed cap.');
  const simulation = await connection.simulateTransaction(transaction, {commitment: 'confirmed', sigVerify: true, replaceRecentBlockhash: false, minContextSlot: fee.context.slot, accounts: {encoding: 'base64', addresses}});
  assert(simulation.context?.slot >= fee.context.slot && simulation.value?.err === null && simulation.value.accounts?.length === addresses.length, 'Exact signed original simulation failed.');
  const after = new Map(addresses.map((address, i) => [address, launchAccountInfo(simulation.value.accounts[i])]));
  await verifyMainnetLaunchAccounts({context: proposal.context, terms: proposal.terms, addresses: proposal.addresses, accounts: after});
  const creatorDebit = safe(beforeMap.get('creator')?.lamports) - safe(after.get(proposal.addresses.creator)?.lamports);
  const operatorDebit = safe(beforeMap.get('operator')?.lamports) - safe(after.get(proposal.addresses.operator)?.lamports);
  const treasuryCredit = safe(after.get(proposal.addresses.treasury)?.lamports) - safe(beforeMap.get('treasury')?.lamports || 0);
  // Simulated post-account balances already include the payer's network fee.
  assert(creatorDebit > 0n && creatorDebit <= BigInt(proposal.terms.maximumCreatorDebitLamports) && operatorDebit >= 0n && operatorDebit <= BigInt(proposal.terms.maximumOperatorDebitLamports) && (proposal.initializeVault ? operatorDebit > 0n : operatorDebit === 0n) && safe(after.get(proposal.addresses.operator).lamports) >= BigInt(admission.policy.authorityFloorLamports) && treasuryCredit === BigInt(proposal.serviceQuote.amountLamports), 'Original current debit credit or protected reserve differs.');
  const latest = await freshContext(options, proposal, started), slot = Math.max(minimum, latest.assetRevisionContextSlot, simulation.context.slot);
  await freshLifetime(options, proposal, slot, started);
  return slot;
}

async function submitOriginal({deployment, env, store, connection, request, approval, now}) {
  const admission = requireMainnetLaunchAdmission({deployment, env, operation: 'register'});
  requireMainnetLaunchPostgres(store, admission);
  exactLaunchObject(request, ['mint', 'intentHash', 'proposalHash', 'transactionBase64']);
  assert.equal(new PublicKey(request.mint).toBase58(), request.mint);
  const started = now(), snapshot = await store.read(), row = snapshot.mainnetLaunchIntents?.[request.mint], proposal = row?.proposal;
  assert(row?.version === 1 && proposal?.terms.mint === request.mint, 'Saved original proposal is required.');
  const {proposalHash, ...body} = proposal;
  assert.equal(mainnetLaunchDigest(body), proposalHash); reconstructPreparedMainnetLaunch(proposal);
  assert.equal(proposal.intent.admissionHash, admission.admissionHash);
  assert.equal(request.intentHash, proposal.intentHash); assert.equal(request.proposalHash, proposalHash);
  const original = Object.fromEntries(['unsignedTransactionBase64', 'messageHash', 'intentHash', 'proposalHash', 'requiredSigners'].map(key => [key, proposal[key]]));
  const assembled = assembleMainnetLaunchSignatures({original, baseTransactionBase64: request.transactionBase64});
  assert(assembled.cryptographicallyComplete, 'Every exact original signature is required.');
  const transaction = VersionedTransaction.deserialize(Buffer.from(request.transactionBase64, 'base64')), signature = bs58.encode(transaction.signatures[0]);
  if (row.transactionBase64 !== undefined) assert.equal(row.transactionBase64, request.transactionBase64, 'Saved signed original differs.');
  // Reconciliation is always read-only, including after the original expires.
  if (row.transport || row.finalized || row.finalizedFailure || row.status === 'registered') return result(signature);
  const approvalPins = {mint: request.mint, intentHash: proposal.intentHash, proposalHash, signedWireSha256: assembled.transactionHash, expiresAt: proposal.intent.expiresAt};
  const admitted = requireMainnetLaunchTransportAdmission({deployment, env, approval, original: approvalPins, now});
  const options = {connection, store, env, admission: admitted, now};
  requireTime(proposal, started, now);
  const archive = await archiveSignedMainnetLaunch({store, env, deployment, request});
  assert(archive.archiveAcknowledged && archive.signedWireSha256 === assembled.transactionHash && archive.signature === signature);
  if (await observedOriginal(connection, signature, proposal.lifetime.minContextSlot)) return result(signature);
  const minimum = await preflight(options, proposal, transaction, started);
  const reservation = {version: 1, reservationId: randomUUID(), signedWireSha256: assembled.transactionHash, signature, approvalHash: approval.digest, policyHash: mainnetLaunchDigest(admitted.transportPolicy), createdAt: new Date(now()).toISOString(), status: 'reserved'};
  const acquired = await store.update(state => {
    requireTime(proposal, started, now);
    requireMainnetLaunchTransportAdmission({deployment, env, approval, original: approvalPins, now});
    const current = state.mainnetLaunchIntents?.[request.mint];
    assert(current?.proposal.proposalHash === proposalHash && current.transactionBase64 === request.transactionBase64 && current.signature === signature);
    if (current.transport || current.finalized || current.finalizedFailure || state.launches?.[request.mint]) return false;
    assert.equal(mainnetLaunchDigest(state.launchServiceQuotes?.[proposal.terms.serviceQuoteId]), mainnetLaunchDigest(proposal.serviceQuote));
    current.transport = structuredClone(reservation); return true;
  });
  if (!acquired) return result(signature);
  // An uncertain reservation COMMIT throws before this readback. On a reopened
  // adapter that reservation is consumed, even if the process never reached RPC.
  const retained = (await store.read()).mainnetLaunchIntents?.[request.mint];
  assert(retained?.transactionBase64 === request.transactionBase64 && mainnetLaunchDigest(retained.transport) === mainnetLaunchDigest(reservation), 'Durable send reservation readback differs.');
  requireTime(proposal, started, now);
  const currentContext = await freshContext(options, proposal, started), lastMinimum = Math.max(minimum, currentContext.assetRevisionContextSlot);
  await freshLifetime(options, proposal, lastMinimum, started);
  if (await observedOriginal(connection, signature, lastMinimum)) return result(signature);
  requireMainnetLaunchTransportAdmission({deployment, env, approval, original: approvalPins, now});
  requireMainnetLaunchPostgres(store, admitted); requireTime(proposal, started, now);
  let outcome = 'uncertain';
  try {
    const received = await connection.sendRawTransaction(Buffer.from(request.transactionBase64, 'base64'), {skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0, minContextSlot: lastMinimum});
    if (received === signature) outcome = 'submitted';
  } catch {
    // Timeout/transport errors do not prove non-payment. Never repeat or renew.
  }
  await store.update(state => {
    const current = state.mainnetLaunchIntents?.[request.mint];
    assert(current?.transactionBase64 === request.transactionBase64 && mainnetLaunchDigest(current.transport) === mainnetLaunchDigest(reservation));
    current.transport.status = outcome;
  });
  return result(signature, outcome === 'submitted' ? 'submitted-original' : 'reconciliation-only');
}

export async function submitMainnetLaunch({deployment, env = process.env, store, connection, request, approval, now = Date.now}) {
  // Refuse before dereferencing any caller-owned credential/store/RPC input.
  requireMainnetLaunchAdmission({deployment, env, operation: 'register'});
  return trackProcessOperation('mainnet-launch-transport', () => submitOriginal({deployment: structuredClone(deployment), env, store, connection, request: structuredClone(request), approval: structuredClone(approval), now}));
}
