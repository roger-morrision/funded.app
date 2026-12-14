import test from 'node:test';
import assert from 'node:assert/strict';
import {admitFixture, loadLaunch, digest} from './mainnet-launch-standard-fixture.mjs';

const oldStack = Error.prepareStackTrace;
test.before(() => {Error.prepareStackTrace = (error, frames) => error.name + ': ' + error.message + '\n' + frames.slice(0, 5).map(frame => ' at ' + frame.getFunctionName() + ' ' + (String(frame.getFileName()).startsWith('data:') ? 'fixture-module' : frame.getFileName()) + ':' + frame.getLineNumber()).join('\n');});
test.after(() => {Error.prepareStackTrace = oldStack;});

function fixture() {
  const f = admitFixture();
  f.release.mainnetLaunchTransportPolicy = {schemaVersion: 1, cluster: 'mainnet-beta', mode: 'exact-original-single-send', maximumNetworkFeeLamports: '15000'};
  f.release.independentReview.mainnetLaunchTransportPolicySha256 = digest(f.release.mainnetLaunchTransportPolicy);
  f.deployment.contractReleaseHash = digest(f.release);
  const deployment = structuredClone(f.deployment); delete deployment.activation.digest;
  f.deployment.activation.digest = digest(deployment);
  f.now = Date.now();
  f.original = {mint: f.release.fundedMint, intentHash: 'a'.repeat(64), proposalHash: 'b'.repeat(64), signedWireSha256: 'c'.repeat(64), expiresAt: new Date(f.now + 30000).toISOString()};
  f.approval = {schemaVersion: 1, cluster: 'mainnet-beta', status: 'approved', reference: 'SYNTHETIC TRANSPORT APPROVAL', runtimeSourceRevision: f.env.FUNDED_BUILD_ID, launchAdmissionHash: f.deployment.activation.digest, transportPolicyHash: digest(f.release.mainnetLaunchTransportPolicy), ...f.original};
  f.approval.digest = digest(f.approval);
  f.options = {deployment: f.deployment, env: f.env, approval: f.approval, original: f.original, now: () => f.now};
  return f;
}

test('default Mainnet transport refuses before touching caller store connection approval or signed wire', async () => {
  const m = await loadLaunch('server/mainnet-launch-transport.mjs');
  const forbidden = new Proxy({}, {get() { assert.fail('Unadmitted transport touched an external reference.'); }});
  await assert.rejects(m.submitMainnetLaunch({deployment: {}, env: {}, store: forbidden, connection: forbidden, request: forbidden, approval: forbidden}), /reviewed|committed/i);
});

test('transport requires a separately reviewed committed policy and an exact per-original operational approval', async () => {
  const f = fixture(), m = await loadLaunch('server/mainnet-launch-transport.mjs', f.release);
  assert.equal(m.requireMainnetLaunchTransportAdmission(f.options).transportPolicy.mode, 'exact-original-single-send');
  for (const mutate of [a => {a.status = 'disabled';}, a => {a.signedWireSha256 = 'd'.repeat(64);}, a => {a.runtimeSourceRevision = 'd'.repeat(40);}, a => {a.launchAdmissionHash = 'd'.repeat(64);}, a => {a.expiresAt = new Date(f.now + 31000).toISOString();}, a => {a.reference = 'PLACEHOLDER';}, a => {a.extra = true;}]) {
    const approval = structuredClone(f.approval); mutate(approval); delete approval.digest; approval.digest = digest(approval);
    assert.throws(() => m.requireMainnetLaunchTransportAdmission({...f.options, approval}));
  }
  assert.throws(() => m.requireMainnetLaunchTransportAdmission({...f.options, now: () => f.now + 30000}), /expir/i);
  const other = fixture(); delete other.release.independentReview.mainnetLaunchTransportPolicySha256;
  const unreviewed = await loadLaunch('server/mainnet-launch-transport.mjs', other.release);
  assert.throws(() => unreviewed.requireMainnetLaunchTransportAdmission(other.options));
});

test('transport policy rejects retries excess network fees and runtime-only policy substitution', async () => {
  for (const mutate of [p => {p.mode = 'retry';}, p => {p.maximumNetworkFeeLamports = '50001';}, p => {p.maximumNetworkFeeLamports = '15001';}, p => {p.maximumNetworkFeeLamports = '015000';}, p => {p.maxRetries = 1;}]) {
    const f = fixture(); mutate(f.release.mainnetLaunchTransportPolicy);
    f.release.independentReview.mainnetLaunchTransportPolicySha256 = digest(f.release.mainnetLaunchTransportPolicy);
    f.deployment.contractReleaseHash = digest(f.release); const deployment = structuredClone(f.deployment); delete deployment.activation.digest; f.deployment.activation.digest = digest(deployment);
    const m = await loadLaunch('server/mainnet-launch-transport.mjs', f.release);
    assert.throws(() => m.requireMainnetLaunchTransportAdmission(f.options));
  }
  const f = fixture(), m = await loadLaunch('server/mainnet-launch-transport.mjs', f.release);
  assert.throws(() => m.requireMainnetLaunchTransportAdmission({...f.options, approval: {...f.approval, digest: '0'.repeat(64)}}));
});
