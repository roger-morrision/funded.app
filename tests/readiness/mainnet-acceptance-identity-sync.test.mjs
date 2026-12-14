import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read=async name=>JSON.parse(await readFile(new URL(`../../config/${name}`,import.meta.url),'utf8'));

test('unreleased Mainnet acceptance identities match the selected public release roles',async()=>{
  const [acceptance,plan,release,candidate]=await Promise.all([
    read('mainnet-acceptance-plan.json'),read('mainnet-deployment-plan.json'),
    read('mainnet-program-release.json'),read('mainnet-review-candidate.json')]);
  const selected=plan.selectedPublicIdentities;
  assert.equal(plan.deploymentMode,'fresh-isolated-mainnet');
  assert.equal(acceptance.cluster,'mainnet-beta');
  assert.equal(acceptance.adminWallet,selected.adminUpgrade);
  assert.equal(acceptance.upgradeAuthority,selected.adminUpgrade);
  assert.equal(plan.adminWallet,selected.adminUpgrade);
  assert.equal(plan.upgradeAuthority,selected.adminUpgrade);
  assert.equal(plan.mainnetProgramId,selected.program);
  assert.equal(release.programId,selected.program);
  assert.equal(candidate.programId,selected.program);
  assert.equal(plan.fundedMint,selected.primaryMint);
  assert.equal(plan.fundedPool,selected.primaryPool);
  assert.equal(release.fundedMint,selected.primaryMint);
  assert.equal(release.fundedPool,selected.primaryPool);
  assert.equal(release.sourceRevision,candidate.sourceRevision);
  assert.deepEqual(release.binary,candidate.binary);
  assert.equal(release.candidate.sourceTree,candidate.contractTree);
  assert.equal(release.independentReview,null);
  assert.equal(release.programDataSha256,null);
  assert.equal(candidate.deployEligible,false);
  assert.equal(plan.mainnetActivationAuthorized,false);
  assert.equal(acceptance.mainnetActivationAuthorized,false);
});

test('unreleased Mainnet artifact descriptor matches the frozen candidate without granting release admission',async()=>{
  const [release,candidate,plan]=await Promise.all([
    read('mainnet-program-release.json'),read('mainnet-review-candidate.json'),read('mainnet-deployment-plan.json')]);
  assert.deepEqual(release.binary,candidate.binary);
  assert.equal(release.sourceRevision,candidate.sourceRevision);
  assert.equal(release.candidate.sourceTree,candidate.contractTree);
  assert.equal(release.programDataSha256,null);
  assert.equal(release.independentReview,null);
  assert.equal(candidate.deployEligible,false);
  assert.equal(plan.mainnetActivationAuthorized,false);
});
