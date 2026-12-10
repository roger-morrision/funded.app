export class DryRunWriteError extends Error {}

// Explicit source-only primitive, never an arbitrary headers override. Private
// bytes are not interpolated into errors or exposed through returned metadata.
function qaOwnerHeaders({origin,path,auth,value}) {
  if(value===undefined)return {};
  try {
    if(origin!=='https://funded.vip'||auth!==true||!['/api/keeper/collect','/api/keeper/settle-v3','/api/keeper/reconcile-v3-collection'].includes(path)
      ||typeof value!=='string'||value.length>512||!/^[A-Za-z0-9_-]+$/.test(value))throw Error();
    const owner=JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
    if(!owner||Object.getPrototypeOf(owner)!==Object.prototype||Object.keys(owner).sort().join(',')!=='capability,caseId,leaseId'
      ||!/^[a-f0-9]{16}$/.test(owner.caseId)||!/^[a-f0-9]{32}$/.test(owner.leaseId)||!/^[a-f0-9]{64}$/.test(owner.capability)
      ||Buffer.from(JSON.stringify(owner)).toString('base64url')!==value)throw Error();
    return {'x-funded-devnet-qa-case':value};
  }catch{throw Error('Invalid private QA source option.');}
}

// `cookie` sends a Cookie header and `setCookie` returns the response cookies, so a
// flow can carry a wallet session without a browser.
export function createApi({ origin, fetchImpl = fetch, dryRun = true, token = null, timeoutMs = 20_000 }) {
  const blockedWrites = [];
  async function call(path, init = {}) {
    const response = await fetchImpl(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(init.timeoutMs || timeoutMs) });
    const data = await response.json().catch(() => ({}));
    const setCookie = response.headers?.getSetCookie?.() || [];
    return { ok: response.ok, status: response.status, data: data.data ?? data, setCookie };
  }
  const authHeader = auth => {
    if (!auth) return {};
    if (!token) throw new Error('This step needs FUNDED_E2E_API_TOKEN_FILE.');
    return { authorization: `Bearer ${token}` };
  };
  return {
    get: async (path, { cookie, auth = false } = {}) => call(path, { headers: { ...(cookie ? { cookie } : {}), ...authHeader(auth) } }),
    async post(path, body, { auth = false, timeout, cookie, qaSourceOwnerHeader } = {}) {
      if (dryRun) { blockedWrites.push(path); throw new DryRunWriteError(`Dry run refused POST ${path}.`); }
      const privateHeaders=qaOwnerHeaders({origin,path,auth,value:qaSourceOwnerHeader});
      const headers = { 'content-type': 'application/json', origin, ...authHeader(auth), ...(cookie ? { cookie } : {}), ...privateHeaders };
      return call(path, { method: 'POST', headers, body: JSON.stringify(body ?? {}), timeoutMs: timeout });
    },
    hasToken: () => Boolean(token),
    blockedWrites: () => blockedWrites.slice(),
  };
}
