import test from 'node:test';
import assert from 'node:assert/strict';
import {developerLockAboutText} from '../src/features/coin/developer-lock-about.js';

const now=Date.UTC(2026,11,19,4,0,0),unlockAt=now/1000+3*3600+12*60;
const base={verified:true,amount:'1500000000000',decimals:6,unlockAt};

test('locked launch shows amount, unlock time and time left',()=>{
  const text=developerLockAboutText({...base,status:'locked'},now);
  assert.equal(text.label,'Developer tokens locked');
  assert.match(text.value,/^1,500,000 tokens locked until .+ \(3h 12m left\)\.$/);
  assert.equal(text.deadline.getTime(),unlockAt*1000);
});

test('claimable, released and no-buy launches read correctly',()=>{
  assert.match(developerLockAboutText({...base,status:'claimable'},now).value,/unlocked .+ Ready to release\.$/);
  assert.match(developerLockAboutText({...base,status:'released',releasedAt:unlockAt},now).value,/sent to the creator wallet\.$/);
  assert.match(developerLockAboutText({status:'not-selected',verified:true,amount:'0'},now).value,/No developer buy/);
});

test('unverified locks keep the saved time; nothing shows without one',()=>{
  assert.match(developerLockAboutText({...base,verified:false,status:'unavailable'},now).value,/Live escrow check unavailable/);
  assert.equal(developerLockAboutText({status:'not-required-for-legacy-launch',verified:false},now),null);
  assert.equal(developerLockAboutText(undefined,now),null);
});
