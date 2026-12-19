// Contact support (#support): send a request, then read the team's replies and answer back.
// Each request has a private access token kept only in this browser; the server stores its hash.
import './support.css';
import { el, button } from '../experience/view-utils.js';

const KEY = 'funded.support-requests.v1', SEEN_KEY = 'funded.support-seen.v1', MAX_SAVED = 20, REFRESH_MS = 60000;
const TOPICS = [['account', 'Account or wallet'], ['trading', 'Buying or selling'], ['rewards', 'Rewards and payouts'],
  ['listing', 'Listing or boosts'], ['bug', 'Something is broken'], ['other', 'Something else']];
const TOPIC_LABEL = Object.fromEntries(TOPICS);
const STATE_LABEL = { open: 'Waiting for the team', answered: 'Team replied', closed: 'Closed' };

const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || '') ?? fallback; } catch { return fallback; } };
const savedRequests = () => (Array.isArray(readJson(KEY, [])) ? readJson(KEY, []) : [])
  .filter(row => /^[a-f0-9]{32}$/.test(row?.id) && /^[a-f0-9]{48}$/.test(row?.token)).slice(-MAX_SAVED);
const when = iso => { const date = new Date(iso); return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; };
const shortWallet = value => `${value.slice(0, 4)}…${value.slice(-4)}`;

function field(labelText, control, hint) {
  const label = el('label', null, 'support-field');
  label.append(el('span', labelText), control);
  if (hint) label.append(el('small', hint));
  return label;
}

export function mountSupportPage(app) {
  const main = document.getElementById('main-content');
  if (!main || document.getElementById('support')) return;
  const page = el('section', null, 'section-block support-page'); page.id = 'support'; page.hidden = true;
  page.setAttribute('aria-labelledby', 'support-title');
  const heading = el('div', null, 'section-heading'), intro = el('div');
  const title = el('h1', 'Contact support'); title.id = 'support-title';
  intro.append(el('p', 'Help', 'eyebrow'), title, el('p', 'Ask a question or tell us about a problem. The team replies here, on this page.'));
  heading.append(intro);

  // New request form
  const form = el('form', null, 'support-box support-form'); form.noValidate = false;
  const topic = el('select'); topic.required = true;
  for (const [value, label] of TOPICS) { const option = el('option', label); option.value = value; topic.append(option); }
  const subject = el('input'); subject.required = true; subject.minLength = 3; subject.maxLength = 120; subject.placeholder = 'Short summary';
  const message = el('textarea'); message.required = true; message.minLength = 10; message.maxLength = 4000; message.rows = 6;
  message.placeholder = 'What happened, what you expected, and any transaction or token address that helps.';
  const contact = el('input'); contact.maxLength = 120; contact.autocomplete = 'email'; contact.placeholder = 'Email or Telegram (optional)';
  const walletBox = el('input'); walletBox.type = 'checkbox';
  const walletLabel = el('label', null, 'support-check'); walletLabel.append(walletBox, el('span'));
  const send = el('button', 'Send request', 'primary-button'); send.type = 'submit';
  const formStatus = el('p', '', 'support-status'); formStatus.setAttribute('role', 'status');
  form.append(el('h2', 'New request'),
    field('Topic', topic), field('Subject', subject), field('Message', message),
    field('Contact details', contact, 'Only the team sees this. Leave it empty to get replies here only.'),
    walletLabel,
    el('p', 'Never share your seed phrase or private key. The team will never ask for it.', 'support-warning'),
    send, formStatus);

  // The visitor's own requests
  const history = el('div', null, 'support-box support-history');
  const historyHead = el('div', null, 'support-history-head');
  const refresh = button('Refresh', () => void load(true)); refresh.className = 'secondary-button';
  historyHead.append(el('h2', 'Your requests'), refresh);
  const historyStatus = el('p', '', 'support-status'); historyStatus.setAttribute('role', 'status');
  const list = el('div', null, 'support-list');
  history.append(historyHead, el('p', 'Requests are saved in this browser. Clearing site data removes access to them.', 'support-note'), historyStatus, list);

  const layout = el('div', null, 'support-layout'); layout.append(form, history);
  page.append(heading, layout);
  const footer = main.querySelector(':scope > .site-footer');
  if (footer) footer.before(page); else main.append(page);

  let enabled = false, sending = false, loading = false, rows = [];
  const open = new Set();

  function syncWallet() {
    const wallet = app.connectedWalletAddress || '';
    walletLabel.hidden = !wallet;
    walletLabel.querySelector('span').textContent = wallet ? `Include my connected wallet (${shortWallet(wallet)}) so the team can look it up` : '';
    if (!wallet) walletBox.checked = false;
  }

  function render() {
    const seen = readJson(SEEN_KEY, {}) || {};
    list.replaceChildren();
    if (!rows.length) { list.append(el('p', 'You have not sent a request from this browser yet.', 'support-empty')); return; }
    for (const row of rows) {
      const item = el('details', null, 'support-item'); item.dataset.state = row.status;
      item.open = open.has(row.id);
      const summary = el('summary'), titleRow = el('span', null, 'support-item-title');
      titleRow.append(el('strong', row.subject));
      const unread = row.lastSupportAt && seen[row.id] !== row.lastSupportAt;
      if (unread) titleRow.append(el('span', 'New reply', 'support-badge'));
      const meta = el('span', `${TOPIC_LABEL[row.category] || 'Request'} · ${when(row.updatedAt)}`, 'support-item-meta');
      summary.append(titleRow, el('span', STATE_LABEL[row.status] || row.status, 'support-pill'), meta);
      const thread = el('ol', null, 'support-thread');
      for (const entry of row.messages) {
        const bubble = el('li', null, `support-message from-${entry.from === 'support' ? 'support' : 'user'}`);
        bubble.append(el('span', `${entry.from === 'support' ? 'Support team' : 'You'} · ${when(entry.at)}`, 'support-message-meta'), el('p', entry.text));
        thread.append(bubble);
      }
      const reply = el('form', null, 'support-reply');
      const text = el('textarea'); text.required = true; text.minLength = 2; text.maxLength = 4000; text.rows = 3;
      text.setAttribute('aria-label', `Reply to ${row.subject}`);
      text.placeholder = row.status === 'closed' ? 'This request is closed. Writing again reopens it.' : 'Add more details or answer the team';
      const replyButton = el('button', 'Send message', 'secondary-button'); replyButton.type = 'submit';
      const replyStatus = el('p', '', 'support-status'); replyStatus.setAttribute('role', 'status');
      reply.append(text, replyButton, replyStatus);
      reply.addEventListener('submit', event => { event.preventDefault(); void followUp(row, text, replyButton, replyStatus); });
      item.append(summary, thread, reply);
      item.addEventListener('toggle', () => {
        if (item.open) {
          open.add(row.id);
          if (row.lastSupportAt) { const next = { ...(readJson(SEEN_KEY, {}) || {}), [row.id]: row.lastSupportAt }; try { localStorage.setItem(SEEN_KEY, JSON.stringify(next)); } catch {} item.querySelector('.support-badge')?.remove(); }
        } else open.delete(row.id);
      });
      list.append(item);
    }
  }

  async function load(manual = false) {
    const saved = savedRequests();
    if (!saved.length) { rows = []; render(); historyStatus.textContent = ''; return; }
    if (loading) return;
    loading = true; refresh.disabled = true;
    if (manual) historyStatus.textContent = 'Checking for replies…';
    try {
      const result = await app.apiRequest('/api/support/requests/lookup', { method: 'POST', body: { items: saved.map(({ id, token }) => ({ id, token })) }, signal: AbortSignal.timeout(12000) });
      if (!result.available || !Array.isArray(result.data?.requests)) throw new Error('Replies are unavailable right now.');
      const order = new Map(saved.map((row, index) => [row.id, index]));
      rows = result.data.requests.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || order.get(b.id) - order.get(a.id));
      historyStatus.textContent = manual ? 'Up to date.' : '';
      render();
    } catch (error) { historyStatus.textContent = error.message || 'Replies are unavailable right now.'; }
    finally { loading = false; refresh.disabled = false; }
  }

  async function followUp(row, text, replyButton, replyStatus) {
    const saved = savedRequests().find(item => item.id === row.id);
    if (!saved || !text.reportValidity()) return;
    replyButton.disabled = true; replyStatus.textContent = 'Sending…';
    try {
      const result = await app.apiRequest(`/api/support/requests/${row.id}/messages`, { method: 'POST', headers: { 'x-support-token': saved.token }, body: { text: text.value }, signal: AbortSignal.timeout(15000) });
      if (!result.available || result.data?.request?.id !== row.id) throw new Error('We could not confirm your message was sent. Refresh before sending again.');
      rows = rows.map(item => item.id === row.id ? result.data.request : item);
      open.add(row.id); render();
    } catch (error) { replyStatus.textContent = error.message; replyButton.disabled = false; }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending || !form.reportValidity()) return;
    if (!enabled) { formStatus.textContent = 'Support requests are not available on this network yet.'; return; }
    const body = { category: topic.value, subject: subject.value, message: message.value, contact: contact.value.trim(),
      wallet: walletBox.checked ? app.connectedWalletAddress || null : null };
    sending = true; send.disabled = true; formStatus.textContent = 'Sending…';
    try {
      const result = await app.apiRequest('/api/support/requests', { method: 'POST', body, signal: AbortSignal.timeout(15000) });
      const { id, token, request } = result.data || {};
      if (!result.available || !/^[a-f0-9]{32}$/.test(id || '') || !/^[a-f0-9]{48}$/.test(token || '')) throw new Error('We could not confirm your request was received. Please try again in a moment.');
      try { localStorage.setItem(KEY, JSON.stringify([...savedRequests(), { id, token, at: request?.createdAt }].slice(-MAX_SAVED))); }
      catch { formStatus.textContent = `Request received, but this browser cannot save it. Keep this reference to quote to the team: ${id}`; return; }
      form.reset(); syncWallet();
      formStatus.textContent = 'Thanks, your request was received. The team’s reply will appear under Your requests.';
      if (request) { rows = [request, ...rows.filter(row => row.id !== id)]; open.add(id); render(); }
    } catch (error) { formStatus.textContent = error.message; }
    finally { sending = false; send.disabled = false; }
  });

  const active = () => location.hash === '#support' && !document.hidden;
  const visit = () => { if (active()) { syncWallet(); void load(); } };
  window.addEventListener('hashchange', visit);
  window.addEventListener('funded:reward-identity-change', syncWallet);
  document.addEventListener('visibilitychange', visit);
  // Re-rendering would wipe a half-written message, so wait while one is being typed.
  const typing = () => [...list.querySelectorAll('textarea')].some(box => box.value || box === document.activeElement);
  setInterval(() => { if (active() && !typing()) void load(); }, REFRESH_MS);

  syncWallet();
  app.apiRequest('/api/support/config', { signal: AbortSignal.timeout(10000) }).then(result => {
    enabled = result.available && result.data?.enabled === true;
    if (!enabled) { formStatus.textContent = 'Support requests are not available on this network yet.'; send.disabled = true; }
  }).catch(() => { formStatus.textContent = 'Support is unreachable right now. Please try again later.'; });
  void load();
}
