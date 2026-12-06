import { chromium } from '@playwright/test';
import { reviewCoin } from './target-coin.mjs';
const BASE = process.env.REVIEW_BASE_URL || 'https://richpad.fun';
const { mint: MINT, symbol: SYMBOL } = await reviewCoin(BASE);
console.log(`review coin: $${SYMBOL} ${MINT}`);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const go = async p => { await page.goto(BASE + p, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(6000); };
const grab = (sel) => page.evaluate(([s, symbol]) => [...document.querySelectorAll(s)].filter(e => e.offsetParent && e.textContent.toLowerCase().includes(symbol.toLowerCase()))
  .map(e => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 170))[0] || '-', [sel, SYMBOL]);
await go('/'); console.log('HOME featured:', await grab('.home-featured-card')); console.log('HOME list   :', await grab('.home-launch-card'));
await go('/#explore'); console.log('EXPLORE     :', await grab('#explore .token-card-shell'));
await go('/#top100'); console.log('TOP100      :', await grab('#top100 tbody tr'));
await go('/#callouts'); console.log('CALLS       :', await grab('.callout-card'));
await go('/token/' + MINT); console.log('TOKEN       :', await page.evaluate(() => ['#coin-price', '#coin-change', '#coin-strip-market-cap', '#coin-liquidity', '#coin-strip-volume', '#coin-holder-count', '#coin-strip-burned'].map(s => s + '=' + (document.querySelector(s)?.textContent.trim() || '-')).join(' ')));
await browser.close();
