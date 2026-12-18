import {mountReferralList} from '../referrals/referral-list.js';
import { currentFeePolicyCopy } from '../fees/fee-policy-copy.js';
import { feeDistributionMarkup } from '../fees/distribution-summary.js';
import { mountAirdropLedger } from '../rewards/airdrop-ledger-page.js';
import './airdrop-discovery.css';
import { text, $, node, $$, disclose } from './dom.js';
import { mountDocsReference } from '../../../docs-reference.js';

function revealCampaignFocus(event) {
  const button = event.currentTarget;
  requestAnimationFrame(() => {
    if (document.activeElement !== button) return;
    const nav = $('.mobile-workspace-nav');
    // Settle native smooth scrolling before measuring navigation and viewport.
    window.scrollTo({top:scrollY, left:scrollX, behavior:'instant'});
    const box = button.getBoundingClientRect(), style = getComputedStyle(button);
    const outline = (parseFloat(style.outlineWidth) || 0) + Math.max(0, parseFloat(style.outlineOffset) || 0);
    const header = $('.topbar');
    const top = header?.getClientRects().length ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    const bottom = nav?.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight;
    const delta = box.top - outline < top ? box.top - outline - top : Math.max(0, box.bottom + outline - bottom);
    if (delta) {
      // Campaigns scroll with the document. Reveal the full outline with the
      // smallest whole-pixel offset, including fractional native display scales.
      window.scrollBy({top:delta < 0 ? Math.floor(delta) : Math.ceil(delta), behavior:'instant'});
    }
  });
}

export function secondaryPages() {
  mountReferralList();
  text('#referral-command-title', 'Your referral dashboard');
  text('#referral-command-center .panel-explainer', 'Get your invite link, review qualified creators, and track your payouts.');
  disclose($('.referral-toolkit'), 'Campaign links and sharing tools');
  for (const button of $$('[data-referral-campaign]')) button.addEventListener('focus', revealCampaignFocus);
  const receipts=$('.burn-receipts-panel');
  if(receipts)receipts.prepend(node('p','field-help','This history shows confirmed burns available to richpad.fun. Total supply can include other burns.'));

  mountAirdropLedger($('#airdrops'));
  const leaderboard=$('#leaderboard');
  if(leaderboard){const note=node('p','source-note','Rankings use confirmed activity available in the current feed.');note.id='leaderboard-source-note';$('.leaderboard-hero',leaderboard)?.after(note);}
  const walletPage=$('#wallet-page');
  if(walletPage&&!$('.wallet-profile-kicker',walletPage))$('.wallet-detail-title',walletPage)?.before(node('p','wallet-profile-kicker','WALLET ACTIVITY'));
  const docs=$('#docs');
  if(docs) mountDocsReference(docs);
  const account=$('#profile');
  if(account){const links=node('nav','workspace-shortcuts');links.setAttribute('aria-label','Account tools');links.innerHTML='<a href="#creator-settings"><strong>Linked X account</strong><span>Creator identity and preferences</span></a><a href="#payments"><strong>Rewards & receipts</strong><span>Review the connected wallet’s activity</span></a>';account.append(links);}
}

export function protocolPage() {
  const root = $('#paid');
  if (!root || $('.paid-reference-hero', root)) return;
  const copy = currentFeePolicyCopy();
  const policyContent = [...root.children];
  const collectionNote = root.querySelector(':scope > p:not(.eyebrow)');
  if (collectionNote) collectionNote.textContent = copy.collection;
  const hero = node('div', 'paid-reference-hero');
  hero.innerHTML = '<span class="paid-hero-mark" aria-hidden="true"><img src="/richpad-mark.svg" alt="" width="110" height="110" /></span><div><p class="eyebrow">$RICH · network token</p><h1>Hold a stake in community rewards.</h1><p>Explore airdrop eligibility, buybacks, and confirmed burns. Eligible $RICH holders can receive launched-token allocations at migration.</p><div class="paid-hero-actions"><a class="primary-button" href="#buybacks">Buy or burn $RICH ↗</a><a class="secondary-button" id="funded-token-chart" href="#explore" hidden>View on Solana ↗</a><a class="secondary-button" href="#explore">Explore launches</a><a class="secondary-button" href="#launch">Burn for a tier</a></div></div>';
  const facts = node('div', 'paid-reference-metrics');
  facts.setAttribute('aria-label', '$RICH token and tier metrics');
  facts.innerHTML = '<div><span>Price</span><strong id="funded-token-price">$—</strong><small id="funded-token-price-note">Verified quote unavailable</small></div><div><span>Market cap</span><strong id="funded-token-market-cap">$—</strong><small id="funded-token-market-cap-note">Verified market unavailable</small></div><div><span>$RICH burned</span><strong id="funded-token-burned">—</strong><small id="funded-token-burned-note">Checking on-chain supply</small></div>' + (import.meta.env?.VITE_SOLANA_CLUSTER === 'mainnet-beta'
    // Mainnet has no in-app launch tiers yet: show holder count and 24h volume instead.
    ? '<div><span>Holders</span><strong id="funded-token-holders">—</strong><small id="funded-token-holders-note">Wallets holding $RICH</small></div><div><span>24h volume</span><strong id="funded-token-volume">—</strong><small id="funded-token-volume-note">Trading volume · last 24 hours</small></div>'
    : '<div><span>Pro tier</span><strong id="funded-token-pro">—</strong><small id="funded-token-pro-note">$RICH burn per launch</small></div><div><span>Premier tier</span><strong id="funded-token-premier">—</strong><small id="funded-token-premier-note">$RICH burn per launch</small></div>');
  const story = node('div', 'funded-token-story');
  story.innerHTML = '<article><h2>What it does here</h2><p>Teams can choose a paid launch tier by burning $RICH. The tier and amount are recorded with the launch, and the badge only appears after verification.</p><p>The burn receipt can be checked on-chain; a tier is a promotion signal, not a promise of liquidity or returns. Standard has no promotion burn; every launch pays the configured SOL service fee.</p></article><article><h2>Why holding it matters</h2><p>Funded launches reserve community tokens for eligible $RICH holders. Eligibility, funding, and delivery are shown through their own records.</p><p>A policy allocation alone is not a completed airdrop. <a href="#airdrops">Review airdrops →</a></p></article><article><h2>The story</h2><p>richpad.fun links launches, creator fee routes, community rewards, and token burns in one place.</p><p>Operations &amp; marketing is the app allocation. Referrals, Daily bonus, $RICH buyback and burn, and AI coin buybacks use separate budgets. <a href="#capital-flow">Follow the fee route →</a></p></article>';
  const contract = node('div', 'funded-token-contract');
  contract.innerHTML = '<span>Contract</span><code id="funded-token-mint">Mint not configured</code><button type="button" id="funded-token-copy" class="secondary-button" disabled>Copy</button>';
  const policy = node('details', 'funded-policy-details advanced-details');
  const policySummary = node('summary', '', 'Read the full fee route policy');
  policy.append(policySummary, ...policyContent);
  const distribution=node('section');distribution.dataset.feeDistribution='protocol';distribution.innerHTML=feeDistributionMarkup({compact:true});
  root.append(hero, facts, distribution, story, contract, policy);
  const tape = node('aside', 'funded-token-tape');
  tape.setAttribute('aria-label', 'Verified Solana token figures');
  tape.innerHTML = '<div id="funded-token-tape-items"><span>Checking verified Solana figures…</span></div>';
  document.body.append(tape);
  $('#funded-token-copy')?.addEventListener('click', async () => {
    const mint = $('#funded-token-copy')?.dataset.mint;
    if (!mint) return;
    try { await navigator.clipboard.writeText(mint); $('#funded-token-copy').textContent = 'Copied'; }
    catch { $('#funded-token-copy').textContent = 'Copy failed'; }
  });
  const detailKicker = $(':scope > .eyebrow', policy);
  if (detailKicker) detailKicker.textContent = 'Fee route details · published policy';
  const detailTitle = $(':scope > h2', policy);
  if (detailTitle) detailTitle.textContent = 'How the fee route works';
  window.dispatchEvent(new Event('funded:token-page-ready'));
}

export function mergePurposePages() {
  const groups = [
    { host: '#my-launches', child: '#community', after: ':scope > .section-heading', childAtEnd: true, label: 'Portfolio sections', links: [['my-launches', 'Overview'], ['community', 'Favorites']] },
    { host: '#paid', child: '#buybacks', after: ':scope > .paid-reference-metrics', label: '$RICH sections', links: [['paid', 'Token overview'], ['buybacks', 'Buy & burn']] },
  ];
  for (const group of groups) {
    const host = $(group.host);
    const child = $(group.child);
    if (!host || !child || host.contains(child)) continue;
    const anchor = $(group.after, host);
    if (!anchor) continue;
    const nav = node('nav', 'purpose-page-nav');
    nav.setAttribute('aria-label', group.label);
    for (const [route, label] of group.links) {
      const link = node('a', '', label);
      link.href = `#${route}`;
      link.dataset.purposeRoute = route;
      nav.append(link);
    }
    anchor.after(nav);
    if (group.childAtEnd) host.append(child);
    else nav.after(child);
  }
}
