import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, PublicKey} from '@solana/web3.js';
import {buildFeeRouterPolicy, deriveFeeRouter, FEE_ROUTER_POLICY_HASH_HEX} from '../../fee-router.js';
import {deriveMintRouterV3} from '../../mint-router-v3.js';

const key = value => Keypair.fromSeed(new Uint8Array(32).fill(value)).publicKey;
const program = key(111), mint = key(112);
const router = deriveMintRouterV3(program, mint);
const input = {...router, scope:'per-mint-v3'};

for (const agencyPolicy of [false, true]) test(`canonical ${agencyPolicy ? 'agency' : 'protected'} V3 policy preserves the fee contract`, () => {
  const policy = buildFeeRouterPolicy({...input, agencyPolicy});
  assert.deepEqual(policy.ingress, {
    source:'pump-create-v2-creator-address', percent:100, shareBps:10_000, recipient:String(router.address),
  });
  assert.deepEqual(policy.router, {
    type:'program-derived-address', seed:'funded-mint-router-v3', mint:String(mint),
    programId:String(program), bump:router.bump, accountMagic:'FUNDMNT3', version:3,
    policyId:'funded-creator-fees-100-in-80-20-out-v1', policyHash:FEE_ROUTER_POLICY_HASH_HEX,
  });
  assert.equal(policy.chain, 'solana');
  assert.deepEqual(policy.lock, {
    required:true, pumpCreatorAtCreation:'funded-app-fee-router-pda', userHasCreatorFeeAuthority:false,
    activationGate:'bonding-curve-creator-equals-router-and-does-not-equal-payer',
  });
  assert.deepEqual(policy.settlement, {
    trigger:'successful-fee-claim', idempotencyKey:'v3-claim-id',
    rule:`on-chain-${agencyPolicy ? 'eight' : 'seven'}-category-80-percent-creator-20-percent-protocol-allocation`,
    creatorSignatureRequired:true, retry:'failed-payouts-remain-pending-to-original-recipient',
  });
  assert.equal(FEE_ROUTER_POLICY_HASH_HEX, '0e057c44e5e3e33772e539c994cf73ed44c69ba7a8f57ba23fffa1c10b890e8b');
});

for (const scope of [undefined, null, '', 'shared-legacy', 'per-mint-v2', 'per-mint-v4']) {
  test(`policy refuses unsupported scope ${String(scope)}`, () => {
    assert.throws(() => buildFeeRouterPolicy({...input, scope}), /explicit per-mint-v3 scope/);
  });
}

test('policy cannot turn historical or shared router identities into V3 by changing scope', () => {
  const [oldAddress, oldBump] = PublicKey.findProgramAddressSync([
    new TextEncoder().encode('funded-mint-router-v2'), mint.toBuffer(),
  ], program);
  for (const identity of [{address:oldAddress, bump:oldBump}, deriveFeeRouter(program)]) {
    assert.throws(() => buildFeeRouterPolicy({...input, ...identity}), /canonical V3 mint router/);
  }
});

test('policy binds the V3 PDA and bump to its exact program and mint', () => {
  for (const change of [
    {programId:key(113)}, {mint:key(114)}, {address:key(115)},
    {bump:(router.bump + 1) % 256}, {bump:undefined}, {address:null}, {mint:null}, {programId:null},
  ]) assert.throws(() => buildFeeRouterPolicy({...input, ...change}), /canonical V3 mint router/);
});

test('canonical V3 policy accepts serialized public keys used in launch metadata', () => {
  assert.deepEqual(buildFeeRouterPolicy({...input, programId:String(program), mint:String(mint), address:String(router.address)}),
    buildFeeRouterPolicy(input));
});
