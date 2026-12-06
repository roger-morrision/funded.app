// The selected reward's review, wallet confirmation and Claim button open in a dialog
// instead of far below a long reward list. The status line moves into the dialog while
// it is open so the payout result stays visible, then returns to its inline position.
let placeholder = null;

export function openXClaimDialog({ onClose, document = globalThis.document } = {}) {
  const dialog = document.querySelector('#x-claim-dialog');
  const status = document.querySelector('#sol-claim-status');
  if (!dialog || typeof dialog.showModal !== 'function') return false;
  if (!dialog.dataset.ready) {
    dialog.dataset.ready = '1';
    dialog.querySelector('[data-x-claim-dialog-close]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }
  if (status && !dialog.contains(status)) {
    placeholder = document.createComment('x-claim-status');
    status.before(placeholder);
    dialog.querySelector('[data-x-claim-dialog-status]')?.append(status);
  }
  dialog.addEventListener('close', () => {
    if (status && placeholder?.parentNode) { placeholder.replaceWith(status); placeholder = null; }
    onClose?.();
  }, { once: true });
  // A finished claim's receipt belongs to that claim only; a running claim keeps its live progress.
  const progress = document.querySelector('#sol-claim-progress');
  if (progress && progress.dataset.running !== 'true') { progress.hidden = true; progress.replaceChildren(); }
  if (!dialog.open) dialog.showModal();
  return true;
}
