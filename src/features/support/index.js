// Adds "Contact support" under Help in the sidebar. Mainnet does not take support
// requests yet (its write allowlist does not include them), so the link stays off there.
import { APP_NET } from '../shared/app-network.js';
import { icon } from '../../../ui-icons.js';

export function mountSupportNav(document = globalThis.document) {
  if (APP_NET !== 'devnet' || document.querySelector('.primary-nav a[href="#support"]')) return;
  const docs = document.querySelector('.primary-nav a[href="#docs"]');
  if (!docs) return;
  const link = document.createElement('a');
  link.className = 'nav-item'; link.href = '#support'; link.setAttribute('aria-label', 'Contact support');
  link.innerHTML = `<span class="nav-icon" data-icon="chat">${icon('chat')}</span>Contact support`;
  if (location.hash === '#support') { link.classList.add('active'); link.setAttribute('aria-current', 'page'); }
  docs.after(link);
}
