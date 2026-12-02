import test from 'node:test';
import assert from 'node:assert/strict';
import {referralEntitlementWindow,REFERRAL_ENTITLEMENT_TTL_MS} from '../server/referral-entitlement-expiry.mjs';

const recordedAt='2026-11-01T00:00:00.000Z',start=Date.parse(recordedAt);
const effective='2026-12-05T00:00:00.000Z';

test('expiry is 30 days from the settlement and is not enforced before the effective date',()=>{
  const before=referralEntitlementWindow({collection:{recordedAt},env:{FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT:effective},now:Date.parse(effective)-1});
  assert.equal(before.expiresAt,new Date(start+REFERRAL_ENTITLEMENT_TTL_MS).toISOString());
  assert.equal(before.enforced,false);assert.equal(before.expired,false);
  const unset=referralEntitlementWindow({collection:{recordedAt},env:{},now:start+REFERRAL_ENTITLEMENT_TTL_MS*5});
  assert.equal(unset.expired,false);
});
test('after the effective date an old settlement is expired and a fresh one is not',()=>{
  const env={FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT:effective},now=Date.parse(effective)+1;
  assert.equal(referralEntitlementWindow({collection:{recordedAt},env,now}).expired,true);
  const fresh=referralEntitlementWindow({collection:{recordedAt:new Date(now-1000).toISOString()},env,now});
  assert.equal(fresh.expired,false);assert.equal(fresh.enforced,true);
});
test('a settlement without a recorded time never expires',()=>{
  const window=referralEntitlementWindow({collection:{},env:{FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT:effective},now:Date.parse(effective)+1});
  assert.equal(window.expiresAt,null);assert.equal(window.expired,false);
});
