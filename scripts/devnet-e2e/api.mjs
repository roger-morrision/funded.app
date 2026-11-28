export class DryRunWriteError extends Error {}

export function createApi({ origin, fetchImpl = fetch, dryRun = true, token = null, timeoutMs = 20_000 }) {
  const blockedWrites = [];
  async function call(path, init = {}) {
    const response = await fetchImpl(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(init.timeoutMs || timeoutMs) });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data: data.data ?? data };
  }
  return {
    get: path => call(path),
    async post(path, body, { auth = false, timeout } = {}) {
      if (dryRun) { blockedWrites.push(path); throw new DryRunWriteError(`Dry run refused POST ${path}.`); }
      const headers = { 'content-type': 'application/json', origin };
      if (auth) {
        if (!token) throw new Error('This step needs FUNDED_E2E_API_TOKEN_FILE.');
        headers.authorization = `Bearer ${token}`;
      }
      return call(path, { method: 'POST', headers, body: JSON.stringify(body ?? {}), timeoutMs: timeout });
    },
    blockedWrites: () => blockedWrites.slice(),
  };
}
