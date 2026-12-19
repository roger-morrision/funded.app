import { SUPPORT_STATES, listSupportRequests, replySupportRequest } from '../support-requests.mjs';
// Called only after the admin session check (and, for writes, the email confirmation).
export async function handleSupportAdmin(req, res, url, { store, body, json, session }) {
  if (!url.pathname.startsWith('/api/admin/support-requests')) return false;
  if (req.method === 'GET' && url.pathname === '/api/admin/support-requests') {
    const status = url.searchParams.get('status') || 'open';
    if (status !== 'all' && !SUPPORT_STATES.includes(status)) return json(res, 400, { error:'Unknown status filter.' });
    return json(res, 200, listSupportRequests(await store.read(), status));
  }
  const id = url.pathname.match(/^\/api\/admin\/support-requests\/([a-f0-9]{32})$/)?.[1];
  if (req.method === 'POST' && id) {
    const result = await replySupportRequest({ store, id, input:await body(req), admin:session?.wallet });
    return json(res, result.status, result.data);
  }
  return json(res, 405, { error:'Method not allowed.' });
}
