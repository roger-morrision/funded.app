import { PublicKey } from '@solana/web3.js';
import { MAINNET_ROUTER_LEN, parseProtocolGuard, ROUTER_BASE_LEN } from './protocol-guard.js';

export const FEE_ROUTER_SEED = 'funded-fee-router-v1';
export const MINT_FEE_ROUTER_V3_SEED = 'funded-mint-router-v3';
export const MINT_FEE_ROUTER_V3_MAGIC = 'FUNDMNT3';
export const MINT_FEE_ROUTER_V3_VERSION = 3;
export const FEE_ROUTER_ACCOUNT_MAGIC = 'FUNDFEE1';
export const FEE_ROUTER_VERSION = 1;
export const FEE_ROUTER_POLICY_ID = 'funded-creator-fees-100-in-80-20-out-v1';
export const FEE_ROUTER_POLICY_HASH_HEX = '0e057c44e5e3e33772e539c994cf73ed44c69ba7a8f57ba23fffa1c10b890e8b';

const expectedPrefix = Uint8Array.from([
  ...new TextEncoder().encode(FEE_ROUTER_ACCOUNT_MAGIC),
  FEE_ROUTER_VERSION,
  ...FEE_ROUTER_POLICY_HASH_HEX.match(/.{2}/g).map(byte => Number.parseInt(byte, 16)),
]);

export function buildExpectedFeeRouterAccountPrefix() {
  return Uint8Array.from(expectedPrefix);
}

export function deriveFeeRouter(programId) {
  const program = new PublicKey(String(programId || '').trim());
  const [address, bump] = PublicKey.findProgramAddressSync([new TextEncoder().encode(FEE_ROUTER_SEED)], program);
  return { programId: program, address, bump };
}

export async function verifyFeeRouterAccount({ connection, programId, commitment = 'confirmed' }) {
  const router = deriveFeeRouter(programId);
  const account = await connection.getAccountInfo(router.address, commitment);
  if (!account) return { ...router, verified: false, reason: 'router-account-not-deployed' };
  if (!account.owner.equals(router.programId)) return { ...router, verified: false, reason: 'router-owner-mismatch' };
  const data = Uint8Array.from(account.data || []);
  // 74 bytes on Devnet; the Mainnet build appends the protocol guard.
  if (data.length !== ROUTER_BASE_LEN && data.length !== MAINNET_ROUTER_LEN
    || expectedPrefix.some((byte, index) => data[index] !== byte) || data[73] !== router.bump) {
    return { ...router, verified: false, reason: 'router-policy-layout-mismatch' };
  }
  const guard = parseProtocolGuard(data);
  if (guard?.paused) return { ...router, authority: new PublicKey(data.slice(41, 73)), guard, verified: false, reason: 'protocol-paused' };
  return { ...router, authority: new PublicKey(data.slice(41, 73)), guard, verified: true, reason: 'verified' };
}

export function buildFeeRouterPolicy({ programId, address, bump, scope, mint, agencyPolicy = false } = {}) {
  if (scope !== 'per-mint-v3') throw new Error('Fee policy requires an explicit per-mint-v3 scope.');
  let program, mintAddress, routerAddress;
  try {
    program = new PublicKey(programId);
    mintAddress = new PublicKey(mint);
    routerAddress = new PublicKey(address);
    const [expectedAddress, expectedBump] = PublicKey.findProgramAddressSync([
      new TextEncoder().encode(MINT_FEE_ROUTER_V3_SEED), mintAddress.toBuffer(),
    ], program);
    if (!routerAddress.equals(expectedAddress) || bump !== expectedBump) throw new Error();
  } catch {
    throw new Error('Fee policy requires the canonical V3 mint router address and bump for its program and mint.');
  }
  return {
    chain: 'solana',
    ingress: {
      source: 'pump-create-v2-creator-address',
      percent: 100,
      shareBps: 10_000,
      recipient: routerAddress.toBase58(),
    },
    router: {
      type: 'program-derived-address',
      seed: MINT_FEE_ROUTER_V3_SEED,
      mint: mintAddress.toBase58(),
      programId: program.toBase58(),
      bump,
      accountMagic: MINT_FEE_ROUTER_V3_MAGIC,
      version: MINT_FEE_ROUTER_V3_VERSION,
      policyId: FEE_ROUTER_POLICY_ID,
      policyHash: FEE_ROUTER_POLICY_HASH_HEX,
    },
    lock: {
      required: true,
      pumpCreatorAtCreation: 'funded-app-fee-router-pda',
      userHasCreatorFeeAuthority: false,
      activationGate: 'bonding-curve-creator-equals-router-and-does-not-equal-payer',
    },
    settlement: {
      trigger: 'successful-fee-claim',
      idempotencyKey: 'v3-claim-id',
      rule: agencyPolicy ? 'on-chain-eight-category-80-percent-creator-20-percent-protocol-allocation'
        : 'on-chain-seven-category-80-percent-creator-20-percent-protocol-allocation',
      creatorSignatureRequired: true,
      retry: 'failed-payouts-remain-pending-to-original-recipient',
    },
  };
}
