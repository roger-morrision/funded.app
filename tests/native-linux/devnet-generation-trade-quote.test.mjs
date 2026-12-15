import test from 'node:test';
import assert from 'node:assert/strict';
import {generationSourceFixture,sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {requireOwnedWalletReferralIdentityRepository} from '../../server/postgres-store.mjs';

const input=trader=>({trader,mint:sourceKey(8),side:'buy',quoteDecimals:9,quoteAmountRaw:'1000000000'});
test('private trade quote retains the sealed signed referral snapshot at its exact qualification cutoff',async t=>{
 const f=await generationSourceFixture(t),quote=await f.generation.prepareTradeFeeQuote(input(f.traderWallet));
 assert.match(quote.referralSnapshotHash,/^[a-f0-9]{64}$/);assert.deepEqual(quote.upline,[f.inviterWallet]);
 const repository=requireOwnedWalletReferralIdentityRepository(f.store),descriptor=f.generation.publicDescriptor();
 const proof=await repository.readUpline({binding:{generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest},wallet:f.traderWallet,qualifiedAtMs:Date.parse(quote.createdAt)});
 assert.equal(repository.inspectUpline(proof).snapshotHash,quote.referralSnapshotHash);
 assert.equal((await f.store.read()).appTradeReferralQuotes[quote.id].referralSnapshotHash,quote.referralSnapshotHash);
});
test('private trade quote preserves missing referral allocation without creating an identity or signing grant',async t=>{
 const f=await generationSourceFixture(t),wallet=sourceKey(9),before=await f.store.read();
 const quote=await f.generation.prepareTradeFeeQuote(input(wallet));
 assert.match(quote.referralSnapshotHash,/^[a-f0-9]{64}$/);assert.deepEqual(quote.upline,[]);
 const after=await f.store.read();assert.equal(after.referrals.attributions[wallet],undefined);
 assert.deepEqual(after.walletAttributionRedemptions,before.walletAttributionRedemptions);
 assert.equal(quote.recipients?.length||0,0);
});
