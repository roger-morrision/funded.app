// Admin: read visitors' support requests and reply. Replies show on the visitor's
// Contact support page. Each reply goes through the usual admin email confirmation.
const STATES = [['open','Waiting for us'],['answered','Answered'],['closed','Closed'],['all','All']];
const STATE_LABEL = Object.fromEntries(STATES);
const TOPICS = {account:'Account or wallet',trading:'Buying or selling',rewards:'Rewards and payouts',listing:'Listing or boosts',bug:'Something is broken',other:'Something else'};
const when = iso => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : ''; };
function el(tag, text, className) { const node = document.createElement(tag); if (text != null) node.textContent = text; if (className) node.className = className; return node; }

export function initAdminSupportRequests({ api, post, show }) {
  const parent = document.querySelector('#workspace'); if (!parent) return;
  const root = el('section', null, 'panel admin-support'); root.id = 'admin-support-requests';
  const head = el('div', null, 'section-head'), intro = el('div');
  intro.append(el('h2', 'Support requests'), el('p', 'Messages sent from the Contact support page. Your reply appears on the visitor’s page; sending one asks for the email code.'));
  const filter = el('select'); filter.setAttribute('aria-label', 'Show support requests');
  for (const [value, label] of STATES) { const option = el('option', label); option.value = value; filter.append(option); }
  const load = el('button', 'Load requests'); load.type = 'button';
  const controls = el('div', null, 'actions'); controls.append(filter, load);
  head.append(intro, controls);
  const counts = el('p', '', 'admin-support-counts'), list = el('div', null, 'admin-support-list');
  root.append(head, counts, list);
  parent.append(root);
  let generation = 0, busy = false, tally = {};
  const showCounts = () => { counts.textContent = `Waiting for us: ${tally.open ?? 0} · Answered: ${tally.answered ?? 0} · Closed: ${tally.closed ?? 0}`; };
  const current = (epoch, request) => !parent.hidden && parent.dataset.sessionEpoch === epoch && request === generation;
  const sync = () => { load.disabled = parent.hidden || busy; filter.disabled = busy; for (const control of list.querySelectorAll('textarea,select,button')) control.disabled = busy || control.closest('article')?.dataset.stale === 'true'; };

  function card(row, epoch, request) {
    const item = el('article', null, 'admin-support-item'); item.dataset.state = row.status;
    const title = el('h3', row.subject);
    const meta = el('p', [TOPICS[row.category] || row.category, STATE_LABEL[row.status] || row.status, `opened ${when(row.createdAt)}`, `updated ${when(row.updatedAt)}`].join(' · '), 'admin-support-meta');
    const who = el('p', null, 'admin-support-meta');
    who.textContent = `Contact: ${row.contact || 'none given'} · Wallet (not verified): ${row.wallet || 'none given'} · Ref ${row.id}`;
    const thread = el('ol', null, 'admin-support-thread');
    for (const message of row.messages || []) {
      const entry = el('li', null, `from-${message.from}`);
      entry.append(el('strong', `${message.from === 'support' ? 'Support' : 'Visitor'} · ${when(message.at)}`), el('p', message.text));
      thread.append(entry);
    }
    const reply = el('textarea'); reply.rows = 4; reply.maxLength = 4000; reply.placeholder = 'Write a reply to the visitor (optional if you only change the status)';
    reply.setAttribute('aria-label', `Reply to ${row.subject}`);
    const status = el('select'); status.setAttribute('aria-label', `Status after saving ${row.subject}`);
    for (const [value, label] of STATES.slice(0, 3)) { const option = el('option', `Then mark: ${label}`); option.value = value; status.append(option); }
    status.value = row.status === 'open' ? 'answered' : row.status;
    reply.addEventListener('input', () => { if (reply.value.trim() && status.value === 'open') status.value = 'answered'; });
    const save = el('button', 'Send reply'); save.type = 'button';
    save.addEventListener('click', async () => {
      if (!current(epoch, request) || busy || item.dataset.stale === 'true') return;
      const input = { text: reply.value.trim(), status: status.value, expectedUpdatedAt: row.updatedAt };
      if (!input.text && input.status === row.status) { show('Write a reply or choose a different status.', true); return; }
      busy = true; sync();
      try {
        const result = await post(`/api/admin/support-requests/${row.id}`, input);
        if (!current(epoch, request)) return;
        const saved = result?.request;
        if (saved?.id !== row.id || saved.status !== input.status) throw Error('Reply could not be confirmed. Reload requests before trying again.');
        tally[row.status] = Math.max(0, (tally[row.status] || 0) - 1); tally[saved.status] = (tally[saved.status] || 0) + 1; showCounts();
        item.replaceWith(card(saved, epoch, request));
        show(input.text ? 'Reply sent. The visitor will see it on their Contact support page.' : 'Status saved.');
      } catch (error) {
        if (current(epoch, request)) { if (error.message !== 'Admin action cancelled.') { item.dataset.stale = 'true'; save.textContent = 'Reload before replying'; } show(error.message, true); }
      } finally { if (current(epoch, request)) { busy = false; sync(); } }
    });
    const actions = el('div', null, 'actions'); actions.append(status, save);
    item.append(title, meta, who, thread, reply, actions);
    return item;
  }

  async function refresh() {
    if (parent.hidden || busy) return;
    const epoch = parent.dataset.sessionEpoch, request = ++generation;
    busy = true; list.replaceChildren(); counts.textContent = 'Loading…'; sync();
    try {
      const result = await api(`/api/admin/support-requests?status=${encodeURIComponent(filter.value)}`);
      if (!current(epoch, request)) return;
      tally = { ...(result.counts || {}) }; showCounts();
      for (const row of result.requests || []) list.append(card(row, epoch, request));
      if (!list.children.length) list.append(el('p', 'No requests in this view.'));
    } catch (error) { if (current(epoch, request)) { counts.textContent = ''; show(error.message, true); } }
    finally { if (current(epoch, request)) { busy = false; sync(); } }
  }
  load.addEventListener('click', () => void refresh());
  filter.addEventListener('change', () => void refresh());
  new MutationObserver(() => {
    if (parent.hidden) { generation++; busy = false; list.replaceChildren(); counts.textContent = ''; }
    else if (!list.children.length) void refresh();
    sync();
  }).observe(parent, { attributes: true, attributeFilter: ['hidden'] });
  sync();
}
