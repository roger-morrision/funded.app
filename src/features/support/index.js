// Adds "Contact support" under Help in the sidebar, once the server confirms it
// accepts support requests on this network.
import { icon } from '../../../ui-icons.js';

export function mountSupportNav(app, document = globalThis.document) {
  if (document.querySelector('.primary-nav a[href="#support"]')) return;
  const docs = document.querySelector('.primary-nav a[href="#docs"]');
  if (!docs) return;
  void app.apiRequest('/api/support/config', { signal: AbortSignal.timeout(10000) }).then(result => {
    if (!result.available || result.data?.enabled !== true || document.querySelector('.primary-nav a[href="#support"]')) return;
    const link = document.createElement('a');
    link.className = 'nav-item'; link.href = '#support'; link.setAttribute('aria-label', 'Contact support');
    link.innerHTML = `<span class="nav-icon" data-icon="chat">${icon('chat')}</span>Contact support`;
    if (location.hash === '#support') { link.classList.add('active'); link.setAttribute('aria-current', 'page'); }
    docs.after(link);
  }).catch(() => {});
}
