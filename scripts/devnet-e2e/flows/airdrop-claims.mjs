import { Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { verifyCommunityProof } from '../../../community-merkle.js';
import { communityAddresses } from '../../../server/community-claim-chain.mjs';
import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, targetMint } from './common.mjs';
import { expectStatus, postRetry, retryTransient } from './feature-support.mjs';

// Reads the community airdrop surface for a mint and proves the guarded entry points refuse
// callers that lack authority. No wallet is funded and nothing is written.
export const isRefusal = status => status >= 400 && status < 500;
const fakeSignature = () => bs58.encode(Keypair.generate().secretKey); // 64 random bytes, 86-88 base58 chars

function verifyRecipientAllocation({ mint, recipient, reserve, result }) {
  const proof = result.data;
  if (!reserve?.verified || reserve.snapshotBasis !== 'pump-migration' || !reserve.dropOpeningSignature
    || !['drop-active','drop-closed'].includes(reserve.status))
    throw new FlowBlockedError('No verified migration drop is available for the selected mint.');
  if (result.status === 503 || result.status === 200 && !['claimable','claimed'].includes(proof?.status))
    throw new FlowBlockedError(`Selected recipient allocation is ${proof?.status || 'unavailable'}.`);
  if (result.status !== 200 || proof.recipient !== recipient || proof.drop !== reserve.drop
    || proof.delivery?.mode !== 'automatic')
    throw new Error('Recipient allocation does not match the selected migration drop and wallet.');
  const addresses = communityAddresses({ programId:reserve.programId, authority:reserve.authority, mint, recipient });
  if (String(addresses.drop) !== reserve.drop) throw new Error('Migration reserve is not the canonical drop for the selected mint.');
  const { status } = proof;
  if (status === 'claimable') {
    if (reserve.status === 'drop-closed') throw new Error('A closed migration drop cannot have a claimable allocation.');
    if (proof.mint !== mint || proof.root !== reserve.merkleRoot || proof.snapshotHash !== reserve.snapshotHash
      || typeof proof.amount !== 'string' || !/^[1-9]\d*$/.test(proof.amount)
      || !Number.isSafeInteger(proof.index) || proof.index < 0 || proof.index >= reserve.leafCount
      || !Array.isArray(proof.proof) || !verifyCommunityProof(proof))
      throw new Error('Recipient allocation has no valid Merkle proof for the verified migration drop.');
    return { recipient, status, amount:proof.amount };
  }
  if (String(addresses.payment) !== proof.payment)
    throw new Error('Existing recipient payment does not match the migration drop and wallet.');
  // The claimed response has neither the Merkle leaf proof nor transaction evidence.
  return { recipient, status, payment:proof.payment, evidence:'api-observed' };
}

export default defineFlow({
  id: 'airdrop-claims', status: 'partial', needs: ['launched mint', 'FUNDED_E2E_API_TOKEN_FILE (optional, for the authorized status read)',
    'FUNDED_E2E_AIRDROP_RECIPIENT (optional, an existing migration-drop recipient address)'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['airdrop-claims'],
  steps: ['GET /api/airdrops/reserves?mint= and report the reserve status (verified or not)',
    'GET /api/rewards/automatic and /api/rewards/experience: airdrop policy is the launched token, community delivery fields present',
    'GET /api/airdrops/allocation for a throwaway wallet: it holds no allocation, so it must not be offered a proof',
    'With an existing recipient: verify its Merkle allocation or observe the API-reported claim status and payment address',
    'POST /api/airdrops/claims/prepare with an invented migration signature: refused, nothing prepared',
    'Unauthenticated claims/status, claims/prepare-qa and approval-instruction are 401',
    'With the API token: claims/status for the mint reports unprepared/prepared/opened (read only)',
    'Community reserve funding, genuine migration snapshot, opening, automatic recipient delivery and sell-back are automated by community-claim',
    'Fresh X-account claims still need real X OAuth; holder, daily-bonus, creator and referral payouts have separate flows or receipt auditors'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', d => typeof d === 'object')],
  async run(ctx) {
    const mint = targetMint(ctx);
    const input = ctx.env.FUNDED_E2E_AIRDROP_RECIPIENT;
    const recipient = input ? new PublicKey(input).toBase58() : null;
    if (recipient && recipient !== input) throw new Error('FUNDED_E2E_AIRDROP_RECIPIENT must be a canonical Solana address.');
    const outsider = Keypair.generate().publicKey.toBase58();
    const get = path => retryTransient(async () => {
      const response = await ctx.api.get(path);
      if ([429, 502, 504].includes(response.status)) throw new Error(`HTTP ${response.status} from ${path}`);
      return response;
    });
    const reserves = await get(`/api/airdrops/reserves?mint=${mint}`);
    const automatic = expectStatus(await get('/api/rewards/automatic'), 200, 'rewards automatic');
    const experience = await get('/api/rewards/experience');
    const allocation = await get(`/api/airdrops/allocation?mint=${mint}&wallet=${outsider}`);
    const recipientResult = recipient ? await get(`/api/airdrops/allocation?mint=${mint}&wallet=${recipient}`) : null;
    const prepare = await postRetry(ctx, '/api/airdrops/claims/prepare', { mint, migrationSignature: fakeSignature() });
    const anonymous = {
      status: (await get(`/api/airdrops/claims/status?mint=${mint}`)).status,
      prepareQa: (await postRetry(ctx, '/api/airdrops/claims/prepare-qa', { mint, migrationSignature: fakeSignature() })).status,
      approval: (await postRetry(ctx, '/api/airdrops/claims/approval-instruction', { mint, appOwner: outsider })).status,
    };
    const authorized = ctx.api.hasToken() ? await ctx.api.get(`/api/airdrops/claims/status?mint=${mint}`, { auth: true }) : null;
    return { mint, outsider, reserves, automatic, experienceStatus: experience.status, allocation, prepareStatus: prepare.status, anonymous, authorized,
      recipient, recipientResult };
  },
  async verify(ctx, r) {
    if (r.reserves.status !== 200) throw new Error(`Reserves returned HTTP ${r.reserves.status}.`);
    const reserve = (r.reserves.data.reserves || []).find(row => row.mint === r.mint) || null;
    const policy = r.automatic.policy || {};
    if (policy.airdropAsset !== 'launched-token') throw new Error(`Automatic reward policy airdropAsset is ${policy.airdropAsset}.`);
    if (r.experienceStatus !== 200) throw new Error(`Rewards experience returned HTTP ${r.experienceStatus}.`);
    // An outsider must never be handed a proof; the status may be a 4xx/503 for an unprepared drop.
    if (r.allocation.status === 200 && (r.allocation.data.proof || r.allocation.data.amount)) throw new Error('A wallet outside the snapshot was offered an airdrop proof.');
    if (!isRefusal(r.prepareStatus)) throw new Error(`claims/prepare with an invented migration signature returned HTTP ${r.prepareStatus}.`);
    for (const [name, status] of Object.entries(r.anonymous)) if (status !== 401) throw new Error(`Unauthenticated ${name} expected 401, got ${status}.`);
    if (r.authorized && ![200, 503].includes(r.authorized.status)) throw new Error(`Authorized claims/status returned HTTP ${r.authorized.status}.`);
    const recipientAllocation = r.recipient ? verifyRecipientAllocation({ mint:r.mint, recipient:r.recipient,
      reserve, result:r.recipientResult }) : null;
    return { mint: r.mint, reserve: reserve ? { status: reserve.status, verified: reserve.verified, claimPreparation: reserve.claimPreparation, reservedTokens: reserve.reservedTokens } : 'no reserve row',
      coverage: r.reserves.data.coverage, allocationForOutsider: r.allocation.status, prepareWithInventedSignature: r.prepareStatus, unauthenticated: r.anonymous,
      authorizedStatus: r.authorized ? { http: r.authorized.status, status: r.authorized.data?.status } : 'skipped: no API token',
      recipientAllocation,
      coveredSeparately: ['community-claim: reserve, migration, opening, delivery and sell-back', 'verify-devnet-reward-receipts.mjs: holder and daily-bonus receipts'],
      notAutomated: ['Fresh X-account identity and claim authentication (real X OAuth session)'] };
  },
});
