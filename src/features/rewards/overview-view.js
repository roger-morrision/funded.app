import { claimStageLabel } from '../shared/claim-stage.js';
import { CATEGORIES, STATE_LABEL, amountText, barShares, categoryTotals, dateText, hasUpcoming, overviewTotals, recentRows, rowAmount } from './overview-model.js';

// Rewards overview: a sidebar with totals and a 2×2 grid with one card per category.
// Rendering only; data and actions come from overview.js.
const el = (document, tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

export function buildBoard(document) {
  const board = el(document, 'div', 'rewards-board'); board.id = 'rewards-board';
  board.innerHTML = `<aside class="rewards-board-side" aria-label="Reward totals">
      <section class="rewards-side-card rewards-ready" aria-labelledby="rewards-ready-title">
        <p class="rewards-kicker" id="rewards-ready-title">Ready to claim</p>
        <strong class="rewards-ready-total" data-board-ready>—</strong>
        <p class="rewards-board-note" data-board-ready-note></p>
        <button type="button" class="primary-button rewards-claim-all" data-board-action="claim-all">Claim all</button>
        <button type="button" class="primary-button rewards-claim-all" data-board-action="connect" hidden>Connect wallet</button>
        <dl class="rewards-ready-split"><div><dt>Claimed (all time)</dt><dd class="is-claimed" data-board-claimed>—</dd></div>
          <div><dt>Upcoming</dt><dd class="is-upcoming" data-board-upcoming>—</dd></div></dl>
      </section>
      <section class="rewards-side-card" aria-labelledby="rewards-by-category-title">
        <p class="rewards-kicker" id="rewards-by-category-title">By category</p>
        <ul class="rewards-by-category" data-board-categories></ul>
      </section>
      <section class="rewards-side-card rewards-next" aria-labelledby="rewards-next-title" data-board-next-card hidden>
        <p class="rewards-kicker" id="rewards-next-title">Next payouts</p>
        <ul class="rewards-next-list" data-board-next></ul>
        <p class="rewards-board-note">Scheduled times only. No per-wallet estimate is published before a payout.</p>
      </section>
    </aside>
    <div class="rewards-board-grid" data-board-cards></div>`;
  const grid = board.querySelector('[data-board-cards]');
  const cards = {};
  for (const category of CATEGORIES) {
    const card = el(document, 'section', 'rewards-card');
    card.id = `reward-card-${category.key}`; card.dataset.rewardCard = category.key;
    card.setAttribute('aria-labelledby', `${card.id}-title`);
    card.innerHTML = `<header class="rewards-card-head"><div><h2 id="${card.id}-title"></h2><p></p></div><span data-card-action></span></header>
      <dl class="rewards-card-stats"><div><dt>Unclaimed</dt><dd class="is-unclaimed" data-stat="unclaimed">—</dd></div>
        <div><dt>Upcoming</dt><dd class="is-upcoming" data-stat="upcoming">—</dd></div>
        <div><dt>Claimed</dt><dd class="is-claimed" data-stat="claimed">—</dd></div></dl>
      <div class="rewards-card-body" data-card-body aria-live="polite"></div>
      <a class="rewards-card-history" href="${category.history}">Full history →</a>`;
    card.querySelector('h2').textContent = category.name;
    card.querySelector('.rewards-card-head p').textContent = category.desc;
    grid.append(card); cards[category.key] = card;
  }
  return { board, cards,
    ready:board.querySelector('[data-board-ready]'), readyNote:board.querySelector('[data-board-ready-note]'),
    claimAll:board.querySelector('[data-board-action="claim-all"]'), connect:board.querySelector('[data-board-action="connect"]'),
    claimed:board.querySelector('[data-board-claimed]'), upcoming:board.querySelector('[data-board-upcoming]'),
    categories:board.querySelector('[data-board-categories]'),
    nextCard:board.querySelector('[data-board-next-card]'), next:board.querySelector('[data-board-next]') };
}

const EMPTY = {
  loading:() => 'Checking…',
  wallet:category => `Connect a wallet to see your ${category.name.toLowerCase()}.`,
  signin:() => 'The wallet sign-in message was not approved. Sign in (a free message, no funds move) to see these rewards.',
  'x-signin':() => 'Sign in with X to see rewards linked to your X account.',
  unavailable:() => 'Temporarily unavailable. Unavailable does not mean zero.',
};

function actionButton(document, category, payload, ctx) {
  if (category.auto) {
    const tag = el(document, 'span', 'rewards-card-action is-auto', 'Auto-paid');
    tag.title = 'Paid to eligible wallets automatically. No claim needed.';
    return tag;
  }
  const status = payload?.status || 'loading';
  const button = el(document, 'button', 'secondary-button rewards-card-action'); button.type = 'button';
  button.dataset.boardCategory = category.key;
  if (status === 'x-signin') { button.textContent = 'Sign in with X'; button.dataset.boardAction = 'x-signin'; return button; }
  if (status === 'signin') { button.textContent = 'Sign in'; button.dataset.boardAction = 'signin'; return button; }
  if (status === 'wallet') { button.textContent = 'Connect wallet'; button.dataset.boardAction = 'connect'; return button; }
  button.dataset.boardAction = 'claim';
  const busy = ctx.busy.has(category.key);
  // While claiming, the button names the current step (sign in, approve in wallet, sending…).
  button.textContent = busy ? claimStageLabel() : 'Claim';
  if (busy) button.setAttribute('aria-busy', 'true');
  const reason = busy ? '' : ctx.claimBlocked(category, payload);
  button.disabled = busy || Boolean(reason);
  if (reason) button.title = reason;
  return button;
}

export function renderCard(refs, category, payload, ctx) {
  const document = refs.board.ownerDocument, card = refs.cards[category.key];
  card.querySelector('[data-card-action]').replaceChildren(actionButton(document, category, payload, ctx));
  const ready = payload?.status === 'ready', totals = categoryTotals(payload), tokens = payload?.tokens || {};
  for (const node of card.querySelectorAll('[data-stat]')) {
    const state = node.dataset.stat;
    node.textContent = !ready ? '—'
      : category.auto && state === 'unclaimed' ? 'Auto-paid'
        : amountText(totals[state], tokens[state], totals.unknown[state] ? 'No estimate' : '0 SOL');
    node.title = node.textContent;
    // Upcoming is shown only when something is on its way for this category.
    if (state === 'upcoming') node.parentElement.hidden = !ready || !hasUpcoming(totals, tokens.upcoming);
  }
  const body = card.querySelector('[data-card-body]');
  if (!ready) { body.replaceChildren(el(document, 'p', 'rewards-card-empty', (EMPTY[payload?.status] || EMPTY.loading)(category))); return; }
  const rows = recentRows(payload.rows);
  if (!rows.length) { body.replaceChildren(el(document, 'p', 'rewards-card-empty', payload.empty || 'Nothing here yet.')); return; }
  const list = el(document, 'ul', 'rewards-card-items');
  for (const row of rows) {
    const item = el(document, 'li', `rewards-item is-${row.state}`);
    const when = dateText(row.at) || row.when || '';
    const label = el(document, 'span', 'rewards-item-label', row.count > 1 && !row.text ? `${row.label} · ${row.count} items` : row.label);
    if (when) label.append(el(document, 'small', null, ` · ${when}`));
    item.append(el(document, 'span', 'rewards-item-tag', STATE_LABEL[row.state]), label, el(document, 'span', 'rewards-item-amount', rowAmount(row)));
    list.append(item);
  }
  body.replaceChildren(list);
  if (payload.note) body.append(el(document, 'p', 'rewards-board-note', payload.note));
}

export function renderSidebar(refs, payloads, ctx) {
  const document = refs.board.ownerDocument, sum = overviewTotals(payloads);
  const wallet = ctx.walletConnected;
  refs.connect.hidden = wallet; refs.claimAll.hidden = !wallet;
  const partial = sum.missing.length ? '≥ ' : '';
  if (!wallet) {
    refs.ready.textContent = '—';
    refs.readyNote.textContent = 'Connect a wallet to see and claim your rewards.';
    refs.claimed.textContent = '—'; refs.upcoming.textContent = '—';
  } else {
    refs.ready.textContent = partial + amountText(sum.unclaimed, sum.tokens.unclaimed);
    refs.claimed.textContent = partial + amountText(sum.claimed, sum.tokens.claimed);
    refs.upcoming.textContent = amountText(sum.upcoming, sum.tokens.upcoming, 'No estimate');
    refs.readyNote.textContent = sum.missing.length
      ? `Not included yet: ${sum.missing.join(', ')}.` : 'X account rewards may be paid to a different receiving wallet.';
  }
  refs.upcoming.parentElement.hidden = !wallet || !sum.anyUpcoming;
  refs.ready.title = refs.ready.textContent;
  const busy = ctx.busy.size > 0;
  refs.claimAll.disabled = busy || !ctx.claimAllAvailable();
  const step = ctx.queue?.total > 1 ? ` (${ctx.queue.index} of ${ctx.queue.total})` : '';
  refs.claimAll.textContent = busy ? `${claimStageLabel()}${step}` : 'Claim all';
  refs.claimAll.toggleAttribute('aria-busy', busy);
  refs.categories.replaceChildren(...ctx.categories.map(category => {
    const payload = payloads[category.key], totals = categoryTotals(payload), ready = payload?.status === 'ready';
    const item = el(document, 'li'), link = el(document, 'button', 'rewards-category-link'); link.type = 'button';
    link.dataset.boardAction = 'focus'; link.dataset.boardCategory = category.key;
    const shares = barShares(totals, category.auto);
    const bar = el(document, 'span', 'rewards-category-bar'); bar.setAttribute('aria-hidden', 'true');
    const unclaimed = el(document, 'span', 'is-unclaimed'); unclaimed.style.width = `${shares.unclaimed}%`;
    const claimed = el(document, 'span', 'is-claimed'); claimed.style.width = `${shares.claimed}%`;
    bar.append(unclaimed, claimed);
    const figures = el(document, 'span', 'rewards-category-figures');
    figures.append(
      el(document, 'span', 'is-unclaimed', !ready ? '—' : category.auto ? 'auto-paid' : `${amountText(totals.unclaimed, payload.tokens?.unclaimed)} unclaimed`),
      el(document, 'span', 'is-claimed', !ready ? '' : `${amountText(totals.claimed, payload.tokens?.claimed)} claimed`));
    link.append(el(document, 'strong', null, category.name), bar, figures);
    item.append(link); return item;
  }));
}

export function renderNext(refs, rows) {
  const document = refs.board.ownerDocument;
  refs.nextCard.hidden = !rows.length;
  refs.next.replaceChildren(...rows.map(([title, when, detail]) => {
    const item = el(document, 'li');
    item.append(el(document, 'span', null, title), el(document, 'b', 'is-upcoming', when));
    if (detail) item.title = detail;
    return item;
  }));
}
