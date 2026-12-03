import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, targetMint } from './common.mjs';
import { expectStatus, postRetry, retryTransient } from './feature-support.mjs';

// Reads the community airdrop surface for a mint and proves the guarded entry points refuse
// callers that lack authority. No wallet is funded and nothing is written.
export const isRefusal = status => status >= 400 && status < 500;
const fakeSignature = () => bs58.encode(Keypair.generate().secretKey); // 64 random bytes, 86-88 base58 chars

export default defineFlow({
  id: 'airdrop-claims', status: 'partial', needs: ['launched mint', 'FUNDED_E2E_API_TOKEN_FILE (optional, for the authorized status read)'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['airdrop-claims'],
  steps: ['GET /api/airdrops/reserves?mint= and report the reserve status (verified or not)',
    'GET /api/rewards/automatic and /api/rewards/experience: airdrop policy is the launched token, community delivery fields present',
    'GET /api/airdrops/allocation for a throwaway wallet: it holds no allocation, so it must not be offered a proof',
    'POST /api/airdrops/claims/prepare with an invented migration signature: refused, nothing prepared',
    'Unauthenticated claims/status, claims/prepare-qa and approval-instruction are 401',
    'With the API token: claims/status for the mint reports unprepared/prepared/opened (read only)',
    'NOT automated: community reserve funding receipt, migration-based snapshot (prepare / prepare-qa) and opening need a creator signature, a real Pump migration and an admin or keeper token; per-recipient claim payouts are server-paid by the community delivery worker',
    'NOT automated: X-account and holder-reward claims need a real X OAuth session; holder/daily-bonus/creator payouts are covered by their own flows'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', d => typeof d === 'object')],
  async run(ctx) {
    const mint = targetMint(ctx);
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
    const prepare = await postRetry(ctx, '/api/airdrops/claims/prepare', { mint, migrationSignature: fakeSignature() });
    const anonymous = {
      status: (await get(`/api/airdrops/claims/status?mint=${mint}`)).status,
      prepareQa: (await postRetry(ctx, '/api/airdrops/claims/prepare-qa', { mint, migrationSignature: fakeSignature() })).status,
      approval: (await postRetry(ctx, '/api/airdrops/claims/approval-instruction', { mint, appOwner: outsider })).status,
    };
    const authorized = ctx.api.hasToken() ? await ctx.api.get(`/api/airdrops/claims/status?mint=${mint}`, { auth: true }) : null;
    return { mint, outsider, reserves, automatic, experienceStatus: experience.status, allocation, prepareStatus: prepare.status, anonymous, authorized };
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
    return { mint: r.mint, reserve: reserve ? { status: reserve.status, verified: reserve.verified, claimPreparation: reserve.claimPreparation, reservedTokens: reserve.reservedTokens } : 'no reserve row',
      coverage: r.reserves.data.coverage, allocationForOutsider: r.allocation.status, prepareWithInventedSignature: r.prepareStatus, unauthenticated: r.anonymous,
      authorizedStatus: r.authorized ? { http: r.authorized.status, status: r.authorized.data?.status } : 'skipped: no API token',
      notAutomated: ['reserve funding receipt', 'migration snapshot prepare/prepare-qa + opening (creator signature, real Pump migration, admin token)',
        'per-recipient claim payout (server-paid delivery worker)', 'X-account claims (real X OAuth session)'] };
  },
});
