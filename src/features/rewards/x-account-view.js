// Keep the same sign-in button and listeners; when connected it becomes a direct "Sign out" action.
export function syncXAccountPresentation(document = globalThis.document) {
  const button = document.querySelector('#x-sign-in');
  if (!button) return;
  const connected = button.dataset.connected === 'true';
  const intro = document.querySelector('[data-x-claim-intro]');
  if (intro) intro.textContent = connected ? 'Claim available rewards and review confirmed account payments.' : 'Sign in with X to view your account rewards.';
  const panel = document.querySelector('#x-claim-panel');
  if (panel) panel.dataset.xConnected = String(connected);
  // Sign out of X is shown directly beside the account, not inside "Account options".
  const menu = document.querySelector('.x-account-menu');
  const target = document.querySelector('[data-x-auth-action]');
  if (target && button.parentElement !== target) target.append(button);
  if (menu) { menu.hidden = true; menu.open = false; }
  button.classList.toggle('primary-button', !connected);
  button.classList.toggle('text-button', connected);
}
