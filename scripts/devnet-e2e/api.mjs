export class DryRunWriteError extends Error {}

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
    async post(path, body, { auth = false, timeout, cookie } = {}) {
      if (dryRun) { blockedWrites.push(path); throw new DryRunWriteError(`Dry run refused POST ${path}.`); }
      const headers = { 'content-type': 'application/json', origin, ...authHeader(auth), ...(cookie ? { cookie } : {}) };
      return call(path, { method: 'POST', headers, body: JSON.stringify(body ?? {}), timeoutMs: timeout });
    },
    hasToken: () => Boolean(token),
    blockedWrites: () => blockedWrites.slice(),
  };
}
