import { tokenIdentityMarkup, requestTokenIdentities } from '../shared/token-identity.js';

// After a verified buy, offer to "call" the coin: a token chat post from a
// holder is recorded as a call at the current market cap (Coin calls board).
// "Call now" is the user's submit: it posts through the authenticated chat API
// and then opens (or stays on) the coin's page with the posted call.
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));

export function showPostBuyCall({ mint, symbol, app, signature, author = app?.connectedWalletAddress, document = globalThis.document }) {
  if (!document?.body || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) return null;
  document.getElementById('post-buy-call')?.remove();
  requestTokenIdentities([mint]);
  const ticker = String(symbol || '').replace(/^\$/, '').slice(0, 20);
  const dialog = document.createElement('dialog');
  dialog.id = 'post-buy-call'; dialog.className = 'post-buy-call';
  dialog.setAttribute('aria-labelledby', 'post-buy-call-title');
  dialog.innerHTML = `<form method="dialog" class="post-buy-call-body">
    <p class="post-buy-call-kicker">Buy verified on Solana</p>
    <h2 id="post-buy-call-title">Call ${ticker ? `$${escapeHtml(ticker)}` : tokenIdentityMarkup(mint, escapeHtml, 'this coin')} now?</h2>
    <p class="post-buy-call-copy">Post why you bought it. Your call includes this purchase's verified amount and entry market cap, and the Coin calls board tracks how it performs.</p>
    <label class="post-buy-call-field"><span>Your call</span>
      <textarea maxlength="280" rows="3" placeholder="What makes this coin worth watching?">${ticker ? `Just bought $${escapeHtml(ticker)}. ` : 'Just bought this coin. '}</textarea></label>
    <div class="post-buy-call-actions">
      <button type="button" class="post-buy-call-skip">Not now</button>
      <button type="button" class="post-buy-call-go primary-button">Call now</button>
    </div>
  </form>`;
  document.body.append(dialog);
  const text = dialog.querySelector('textarea');
  const close = () => {
    dialog.close(); dialog.remove();
  };
  dialog.querySelector('.post-buy-call-skip').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  const go = dialog.querySelector('.post-buy-call-go');
  go.addEventListener('click', async () => {
    const message = text.value.trim();
    if (!message) { text.focus(); return; }
    const purchase=signature&&author?{mint,signature,author}:null;
    // Away from this coin's page, post the call now, then open the coin's page
    // on its chat tab: no second Post click is needed there.
    if (app?.getCoinMintAddress?.() !== mint && app?.tokenChatRequest) {
      if (go.disabled) return;
      go.disabled = true; go.textContent = 'Posting…';
      try {
        const purchaseSignature = purchase && purchase.author === app.connectedWalletAddress ? purchase.signature : null;
        const body = { text: app.normalizeTokenChatText ? app.normalizeTokenChatText(message) : message, ...(purchaseSignature ? { purchaseSignature } : {}) };
        const response = await app.tokenChatRequest('post', body, mint);
        if (!response?.available || !response.data?.message) throw new Error(response?.error || 'Your call was not confirmed. Please try again.');
        try { globalThis.sessionStorage?.setItem('funded.postBuyCall.result', JSON.stringify({ mint, calloutStatus: response.data.calloutStatus || null, callout: Boolean(response.data.message.callout) })); } catch { /* optional */ }
        close();
        globalThis.location.assign(`/token/${encodeURIComponent(mint)}?compose=callout`);
      } catch (error) {
        app.showToast?.(error?.message || 'Your call could not be posted.');
        go.disabled = false; go.textContent = 'Call now';
      }
      return;
    }
    close();
    if(app)app.postBuyCallPurchase=purchase;
    app?.ensureCoinChatTab?.();
    const tab = document.querySelector('[data-coin-tab="chat"]');
    if (tab && !tab.classList.contains('active')) tab.click();
    const form = document.querySelector('#coin-chat-form');
    const field = form?.querySelector('input:not([type="checkbox"]), textarea');
    if (!form || !field) return;
    field.value = message.slice(0, Number(field.maxLength) > 0 ? Number(field.maxLength) : 280);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    form.scrollIntoView({ block: 'center' });
    form.requestSubmit();
  });
  dialog.showModal();
  text.focus(); text.setSelectionRange(text.value.length, text.value.length);
  return dialog;
}
