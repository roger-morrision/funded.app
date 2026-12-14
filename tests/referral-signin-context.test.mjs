import test from 'node:test';
import assert from 'node:assert/strict';
import { walletSignInReferralContext } from '../src/features/referrals/signin-context.js';

const first = 'FND-AAAAAAAA', second = 'FND-BBBBBBBB';
const attribution = { code:first, source:'telegram', wallet:'wallet-a', serverVerified:true };

test('current URL referral is normalized when saved first touch is ineligible', () => {
  assert.deepEqual(walletSignInReferralContext({ search:'?ref=fnd-bbbbbbbb&src=X', attribution, wallet:'wallet-b' }),
    { referralCode:second, referralSource:'x' });
  assert.deepEqual(walletSignInReferralContext({ search:'?ref=FND-BBBBBBBB&src=invalid', attribution }),
    { referralCode:second, referralSource:'direct' });
});

test('eligible saved first touch takes priority over a later URL invite', () => {
  for (const saved of [{ code:first, source:'telegram' }, attribution]) {
    assert.deepEqual(walletSignInReferralContext({ search:'?ref=FND-BBBBBBBB&src=x', attribution:saved, wallet:'wallet-a' }),
      { referralCode:first, referralSource:'telegram' });
  }
});

test('saved bound invite is eligible only for the exact known wallet', () => {
  for (const wallet of [undefined, null, '', 'wallet-b']) {
    assert.deepEqual(walletSignInReferralContext({ attribution, wallet }), { referralCode:null, referralSource:null });
  }
  assert.deepEqual(walletSignInReferralContext({ attribution, wallet:'wallet-a' }), { referralCode:first, referralSource:'telegram' });
});

test('unbound first touch survives navigation without a known wallet', () => {
  assert.deepEqual(walletSignInReferralContext({ search:'?src=x', attribution:{ code:first, source:'community' } }),
    { referralCode:first, referralSource:'community' });
});

test('invalid referral falls back only to eligible saved context without mutating it', () => {
  const saved = Object.freeze({ code:' fnd-aaaaaaaa ', source:' LinkedIn ', wallet:'wallet-a' });
  assert.deepEqual(walletSignInReferralContext({ search:'?ref=bad&src=x', attribution:saved, wallet:'wallet-a' }),
    { referralCode:first, referralSource:'linkedin' });
  for (const value of [null, {}, { code:'bad' }]) assert.deepEqual(walletSignInReferralContext({ attribution:value }),
    { referralCode:null, referralSource:null });
});

test('all established referral sources remain available and arbitrary values become direct', () => {
  for (const source of ['x','telegram','whatsapp','facebook','linkedin','reddit','social','community','creator','direct']) {
    assert.equal(walletSignInReferralContext({ attribution:{ code:first, source } }).referralSource, source);
  }
  for (const source of ['', 'not-a-channel', '<script>', 'x\nother']) {
    assert.equal(walletSignInReferralContext({ attribution:{ code:first, source } }).referralSource, 'direct');
  }
});
