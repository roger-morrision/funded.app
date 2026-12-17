// Live progress for an X reward claim: shown under the Claim button inside the claim dialog so the
// user can see which stage is running, how long it has taken, and the final receipt or failure.
export const CLAIM_STEPS = [
  ['wallet', 'Checking your receiving-wallet sign-in'],
  ['server', 'Preparing and verifying this claim'],
  ['finalize', 'Confirming the payout is finalized and your balance increased'],
];

const sol = lamports => {
  try { return (Number(BigInt(lamports)) / 1e9).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0'); } catch { return '—'; }
};

export function createClaimProgress(root, { explorerHref = () => '', now = Date.now, schedule = setInterval, cancel = clearInterval } = {}) {
  if (!root) return { start() {}, step() {}, note() {}, success() {}, paid() {}, pending() {}, blocked() {}, fail() {}, stop() {} };
  const doc = root.ownerDocument;
  const el = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
  let current = null, startedAt = 0, stepStartedAt = 0, noteText = '', timer = null, finished = false;
  const state = id => {
    const index = CLAIM_STEPS.findIndex(([key]) => key === id), at = CLAIM_STEPS.findIndex(([key]) => key === current);
    if (finished === true || index < at) return 'done';
    if (index > at || finished === 'pending') return 'pending';
    return finished === 'failed' ? 'failed' : 'active';
  };
  function renderSteps() {
    root.replaceChildren();
    root.dataset.running = finished ? 'false' : 'true';
    root.hidden = false;
    const list = el('ol', 'x-claim-steps-live');
    for (const [id, label] of CLAIM_STEPS) {
      const item = el('li', `claim-step ${state(id)}`);
      item.append(el('span', 'claim-step-mark', { done: '✓', active: '…', failed: '!', pending: '' }[state(id)] || ''), el('span', 'claim-step-label', label));
      if (state(id) === 'active') {
        const seconds = Math.max(0, Math.round((now() - stepStartedAt) / 1000));
        item.append(el('span', 'claim-step-time', ` ${seconds}s`));
        if (noteText) item.append(el('small', 'claim-step-note', noteText));
      }
      list.append(item);
    }
    root.append(list);
  }
  const tick = () => { if (current && !finished) renderSteps(); };
  return {
    start() { finished = false; current = CLAIM_STEPS[0][0]; startedAt = stepStartedAt = now(); noteText = ''; renderSteps();
      cancel(timer); timer = schedule(tick, 1000); },
    step(id) { if (finished || id === current) return; current = id; stepStartedAt = now(); noteText = ''; renderSteps(); },
    note(text,{resetClock=false}={}) { noteText = String(text || ''); if (!finished) { if(resetClock)stepStartedAt=now();renderSteps(); } },
    success({ amountLamports, signature = '' } = {}) {
      cancel(timer); timer = null; finished = true; renderSteps();
      const box = el('div', 'claim-result paid');
      box.append(el('strong', '', `Claimed ${sol(amountLamports)} SOL`),
        el('span', '', ` in ${Math.max(1, Math.round((now() - startedAt) / 1000))}s. Finalized on Solana and verified.`));
      const href = signature ? explorerHref(signature) : '';
      if (href) { const link = el('a', '', 'View payout transaction'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; box.append(doc.createElement('br'), link); }
      root.append(box);
    },
    // The wallet-approved payout is confirmed on Solana; the server's final check continues.
    paid({ amountLamports, signature = '' } = {}) {
      if (finished) return;
      cancel(timer); timer = null; finished = true; renderSteps();
      const box = el('div', 'claim-result paid');
      box.append(el('strong', '', `Paid ${sol(amountLamports)} SOL`),
        el('span', '', ` in ${Math.max(1, Math.round((now() - startedAt) / 1000))}s. Confirmed on Solana; the final check finishes in the background.`));
      const href = signature ? explorerHref(signature) : '';
      if (href) { const link = el('a', '', 'View payout transaction'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; box.append(doc.createElement('br'), link); }
      root.append(box);
    },
    pending(message) {
      cancel(timer); timer = null; finished = 'pending'; renderSteps();
      const box = el('div', 'claim-result pending');
      box.append(el('strong', '', 'Claim status pending. '),
        el('span', '', `${message || 'The claim outcome is not confirmed yet.'} The server may still finish this claim. Refresh Rewards to check its existing payment before trying again.`));
      root.append(box);
    },
    blocked(message) {
      cancel(timer); timer = null; finished = 'failed'; renderSteps();
      const box = el('div', 'claim-result pending');
      box.append(el('strong', '', 'Saved approval needs review. '),
        el('span', '', String(message || 'The saved approval is not currently valid for submission. The original is retained. A new approval requires separate authorization; no new approval has been requested.').replace(/^Saved approval needs review\. /,'')));
      root.append(box);
    },
    fail(message) {
      cancel(timer); timer = null; finished = 'failed'; renderSteps();
      const box = el('div', 'claim-result failed');
      box.append(el('strong', '', 'Claim not completed. '), el('span', '', String(message || 'The claim could not be completed.')));
      root.append(box);
    },
    stop() { cancel(timer); timer = null; },
  };
}
