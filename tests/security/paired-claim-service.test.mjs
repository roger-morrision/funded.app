import test from 'node:test';
import assert from 'node:assert/strict';
import {createPairedClaimTransport} from '../../server/paired-claim-transport.mjs';
import {createPairedClaimService,requirePairedClaimSession} from '../../server/paired-claim-service.mjs';
import {pairedClaimFixture} from '../helpers/paired-claim-fixture.mjs';
import {createPairedTokenClaimRoutes} from '../../server/routes/paired-token-claims.mjs';

test('paired service and transport reject caller-owned stores before signer or RPC dependencies',()=>{
 const fail=()=>assert.fail('Unowned dependency accessed.');
 for(const factory of [createPairedClaimTransport,createPairedClaimService])assert.throws(()=>factory({store:{read:fail,backend:'postgres'},generation:{requireSource:fail},connection:new Proxy({},{get:fail}),authority:new Proxy({},{get:fail})}),/owned|PostgreSQL/i);
});

test('paired route composition refuses an unowned service callback instead of granting execution by injection',()=>{
 assert.throws(()=>createPairedTokenClaimRoutes({store:{read:()=>assert.fail()},pairedClaimService:{prepare:()=>assert.fail(),submit:()=>assert.fail()},respond:()=>{}}),/owned|service|PostgreSQL/i);
});

test('paired session scoping rejects expiry and receiving-wallet changes without altering exact levels',async()=>{
 const f=await pairedClaimFixture({kind:'referral'}),now=1000,session={wallet:f.intent.wallet,expiresAt:2000};
 assert.equal(requirePairedClaimSession({session,wallet:f.intent.wallet,now}),f.intent.wallet);
 for(const changed of [{...session,expiresAt:1000},{...session,expiresAt:NaN},{...session,wallet:f.intent.authority},{}])assert.throws(()=>requirePairedClaimSession({session:changed,wallet:f.intent.wallet,now}),/wallet|session|expired/i);
});
