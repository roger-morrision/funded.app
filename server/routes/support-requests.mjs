import { readJsonBody } from '../request-body.mjs';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { clientAddress } from '../client-address.mjs';
import { mainnetMutationBlocked } from '../network-write-policy.mjs';
import { SUPPORT_CATEGORIES, createSupportRequest, lookupSupportRequests, addUserMessage } from '../support-requests.mjs';

const minute = () => Math.floor(Date.now() / 60000) * 60000, day = () => Math.floor(Date.now() / 86400000) * 86400000;

// Public support routes: config, new request, read own requests, follow-up message.
export function createSupportRequestRoutes({ store, cluster }) {
  return async (req, res, url) => {
    if (!url.pathname.startsWith('/api/support/')) return false;
    const json = (status, body) => { res.writeHead(status, { 'content-type':'application/json', 'cache-control':'no-store' }); res.end(JSON.stringify(body)); return true; };
    const enabled = !mainnetMutationBlocked(cluster, 'POST', '/api/support/requests');
    if (req.method === 'GET' && url.pathname === '/api/support/config') return json(200, { enabled, cluster, categories:SUPPORT_CATEGORIES });
    if (req.method !== 'POST') return json(405, { error:'Method not allowed.' });
    if (!enabled) return json(503, { error:'Support requests are not available on this network yet.' });
    if (!allowedAuthOrigin(req, process.env.CORS_ORIGIN)) return json(403, { error:'Send requests from the app.' });
    const client = clientAddress(req);
    const read = async maxBytes => { try { return await readJsonBody(req, { maxBytes }); } catch { return undefined; } };
    if (url.pathname === '/api/support/requests') {
      if (!await store.chargeRpcRate(`support-create:${client}`, 1, 3, minute())
        || !await store.chargeRpcRate(`support-create-day:${client}`, 1, 20, day())
        || !await store.chargeRpcRate('support-create:global', 1, 500, day())) return json(429, { error:'Too many requests sent. Please wait a few minutes and try again.' });
      const input = await read(12000);
      if (input === undefined) return json(400, { error:'Request is too large or malformed.' });
      const result = await createSupportRequest({ store, input, cluster });
      return json(result.status, result.data);
    }
    if (url.pathname === '/api/support/requests/lookup') {
      if (!await store.chargeRpcRate(`support-read:${client}`, 1, 30, minute())) return json(429, { error:'Wait a moment before checking again.' });
      const input = await read(6000);
      const result = await lookupSupportRequests({ store, items:input?.items });
      return json(result.status, result.data);
    }
    const id = url.pathname.match(/^\/api\/support\/requests\/([a-f0-9]{32})\/messages$/)?.[1];
    if (id) {
      if (!await store.chargeRpcRate(`support-message:${client}`, 1, 6, minute())) return json(429, { error:'Wait a moment before sending another message.' });
      const input = await read(12000);
      if (input === undefined) return json(400, { error:'Message is too large or malformed.' });
      const result = await addUserMessage({ store, id, token:String(req.headers['x-support-token'] || ''), input });
      return json(result.status, result.data);
    }
    return json(404, { error:'Support route not found.' });
  };
}
