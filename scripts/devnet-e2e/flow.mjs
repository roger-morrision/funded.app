import { PROGRAM_ID } from './config.mjs';

export class FlowBlockedError extends Error {}
export class FlowScheduledError extends Error {
  constructor(message, dueAt = null, info = null) { super(message); this.dueAt = dueAt; this.info = info; }
}

const check = async (name, fn) => {
  try { return { name, ...(await fn()) }; } catch (error) { return { name, ok: false, detail: String(error.message || error) }; }
};

export function commonPreconditions(ctx) {
  const { config, api, chain } = ctx;
  return Promise.all([
    check('app-health', async () => {
      const r = await api.get('/api/health');
      // A reset preview rejects every write and reports no launch policy.
      if (r.data?.resetPreview === true) return { ok: false, detail: `read-only Devnet reset preview (build ${r.data.build || 'unknown'}); financial writes are disabled` };
      const policy = r.data?.launchPolicy;
      return { ok: r.ok && policy?.cluster === 'devnet' && policy.feeRouterProgramId === PROGRAM_ID, detail: `http ${r.status} cluster ${policy?.cluster}` };
    }),
    check('rpc-genesis', async () => ({ ok: (await chain.genesisHash()) === ctx.genesis, detail: 'Devnet genesis' })),
    check('program-pin', async () => {
      const sha = await chain.programDataSha256(config.programId);
      return { ok: sha === config.programDataSha256, detail: sha ? `onchain ${sha.slice(0, 12)}...` : 'program missing' };
    }),
  ]);
}

export function defineFlow(spec) {
  const flow = { status: 'partial', needs: [], steps: [], budgetLamports: 0n, pre: async () => [], ...spec };
  return Object.freeze({
    ...flow,
    hasRun: Boolean(spec.run),
    async preconditions(ctx) {
      ctx.commonChecks ||= await commonPreconditions(ctx);
      return [...ctx.commonChecks, ...(await flow.pre(ctx))];
    },
    async run(ctx) {
      if (!spec.run) throw new FlowBlockedError(spec.blocked || 'No automated live step for this flow.');
      return spec.run(ctx);
    },
    async verify(ctx, result) {
      if (!spec.verify) throw new FlowBlockedError(spec.blocked || 'No automated verification for this flow.');
      return spec.verify(ctx, result);
    },
  });
}
