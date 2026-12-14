import test from 'node:test';
import assert from 'node:assert/strict';
import {xClaimProgressCopy} from '../src/features/rewards/x-claim-progress-copy.js';

test('X progress names each known phase without asserting a paid or submitted outcome',()=>{
 for(const phase of ['automation','vault','funding','reserve','cycle','payout']){
  const preparing=xClaimProgressCopy({stage:'preparing',phase});
  assert.equal(preparing.phase,phase);assert.match(preparing.status,/Preparing/);assert.doesNotMatch(preparing.status,/Approve/);
  assert.match(xClaimProgressCopy({stage:'awaiting-wallet',phase}).status,/Approve/);
  for(const stage of ['wallet-signed','verifying']){
   const copy=xClaimProgressCopy({stage,phase});assert.match(copy.status,/Verifying/);assert.doesNotMatch(copy.status,/paid|finalized|submitted/i);
  }
 }
 assert.equal(xClaimProgressCopy({stage:'paid',phase:'payout'}),null);
});

test('unknown or inherited phase values keep X progress generic and never display supplied content',()=>{
 for(const phase of [undefined,'unknown','__proto__','<script>','constructor',{},null]){
  const copy=xClaimProgressCopy({stage:'preparing',phase});assert.equal(copy.phase,null);assert.match(copy.status,/X rewards/);assert.doesNotMatch(copy.status,/<|__proto__|constructor/);
  assert.doesNotMatch(xClaimProgressCopy({stage:'verifying',phase}).status,/approved|paid|finalized|submitted/i);
 }
 assert.equal(xClaimProgressCopy({stage:'anything',phase:'payout'}),null);
});
