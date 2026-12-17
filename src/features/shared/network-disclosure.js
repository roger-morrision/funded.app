export function networkDisclosure(cluster, readOnly = false) {
  if (cluster === 'devnet') return { label:`DEVNET · test SOL${readOnly ? ' · read only' : ''}`, detail:`Test SOL and test tokens have no monetary value.${readOnly ? ' Transaction signing is disabled in this preview.' : ''}` };
  if (cluster === 'mainnet-beta') return readOnly
    ? { label:'MAINNET · read only', detail:'Mainnet data is shown. Transaction signing is disabled in this preview.' }
    : { label:'MAINNET · real SOL', detail:'Transactions use real SOL and tokens. Verify the network, mint and quote before signing.' };
  return { label:'Network unavailable', detail:'Do not sign until the network is verified.' };
}
export function mountNetworkDisclosure({ cluster, readOnly }, document = globalThis.document) {
  const copy = networkDisclosure(cluster,readOnly);
  if (!document.getElementById('network-disclosure')) {
    const badge = document.createElement('a');
    badge.id = 'network-disclosure'; badge.className = 'network-disclosure'; badge.href = '#profile';
    badge.dataset.cluster = String(cluster || '');
    badge.textContent = copy.label; badge.title = copy.detail; badge.setAttribute('aria-label',`${copy.label}. ${copy.detail}`);
    document.querySelector('.top-actions')?.prepend(badge);
  }
}
