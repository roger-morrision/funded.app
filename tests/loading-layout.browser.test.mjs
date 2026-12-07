import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const styles = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('\n');
function section(start) {
  const offset = html.indexOf(start);
  let depth = 0;
  for (const match of html.slice(offset).matchAll(/<section\b|<\/section>/g)) {
    depth += match[0] === '</section>' ? -1 : 1;
    if (!depth) return html.slice(offset, offset + match.index + 10);
  }
  throw Error('Unclosed fixture section');
}
async function fixture(page, body, route) {
  await page.route('**/*', async request => {
    const url = new URL(request.request().url());
    if (url.hostname !== 'layout.test') return request.abort();
    if (url.pathname.startsWith('/api/')) return request.fulfill({ json: { verifiedPayouts: [] } });
    if (request.request().resourceType() === 'image') return request.abort();
    if (url.pathname === '/') return request.fulfill({ contentType: 'text/html', body: `${styles}<body class="page-route-${route}"><main id="main-content">${body}</main>` });
    if (url.pathname.endsWith('.css') && request.request().resourceType() === 'script') return request.fulfill({ contentType: 'text/javascript', body: '' });
    const asset = await readFile(new URL(`..${url.pathname}`, import.meta.url)).catch(() => readFile(new URL(`../public${url.pathname}`, import.meta.url)));
    return request.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.woff2') ? 'font/woff2' : 'text/javascript', body: asset });
  });
  await page.goto(`http://layout.test/#${route}`);
  await page.evaluate(() => document.fonts.ready);
}

test('Docs supplementary cards start collapsed and retain the same disclosure when guides mount', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await fixture(page, section('<section class="support-grid section-block" id="docs">'), 'docs');
    assert.equal(await page.locator('#docs > .support-card').count(), 0, 'help cards must not flash before the guide browser loads');
    assert.equal(await page.locator('#docs .docs-more').count(), 1);
    assert.equal(await page.locator('#docs .docs-more').getAttribute('open'), null);
    assert.ok(await page.locator('.docs-guide-loading').evaluate(node => node.getBoundingClientRect().height >= innerHeight), 'reserve the first viewport until guides mount');
    await page.locator('#docs .docs-more > summary').click();
    await page.evaluate(async () => {
      const more = document.querySelector('#docs .docs-more');
      const { mountDocsReference } = await import('/docs-reference.js');
      mountDocsReference(document.querySelector('#docs'));
      mountDocsReference(document.querySelector('#docs'));
      window.sameDisclosure = more === document.querySelector('#docs .docs-more');
    });
    assert.equal(await page.evaluate(() => window.sameDisclosure), true);
    assert.equal(await page.locator('#docs .docs-more[open]').count(), 1, 'mounting preserves an expanded disclosure');
    assert.equal(await page.locator('#docs .docs-more #docs-source-map').count(), 1);
    assert.equal(await page.locator('#docs .docs-guide-layout').count(), 1);
    assert.equal(await page.locator('.docs-guide-loading').count(), 0);
    await page.locator('[data-docs-topic="launch"]').click();
    assert.match(await page.locator('#docs-guide-article h1').innerText(), /Create a coin/);
    const topics=page.locator('[data-docs-topic]');
    for(let index=0;index<await topics.count();index++){
      await topics.nth(index).focus();
      await topics.nth(index).press('Enter');
      const link=page.locator('#docs-guide-article .docs-guide-link');
      assert.doesNotMatch(await link.innerText(),/undefined|NaN/,'every guide has a real action label');
      assert.doesNotMatch(await link.getAttribute('href'),/undefined/,'every guide action has a destination');
    }
  } finally { await browser.close(); }
});

for (const width of [320, 390, 900, 1280]) {
  test(`hero carousel controls preserve the following section at ${width}px`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await fixture(page, section('<section class="hero-section"') + '<section id="after-hero">Featured tokens</section>', 'overview');
      const top = () => page.locator('#after-hero').evaluate(node => node.getBoundingClientRect().top);
      const initial = await top();
      await page.evaluate(async () => {
        const { initializeHeroBenefitsCarousel } = await import('/src/features/home/hero-benefits-carousel.js');
        initializeHeroBenefitsCarousel();
      });
      await page.waitForTimeout(100);
      assert.ok(Math.abs(await top() - initial) <= 1, `carousel controls moved the following section by ${await top() - initial}px`);
      if (width <= 560) assert.ok(await page.locator('.hero-benefits-nav').isVisible());
    } finally { await browser.close(); }
  });
  test(`Analytics chart mount and populated proof totals keep following content still at ${width}px`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await fixture(page, section('<section class="analytics-detail section-block"'), 'analytics-detail');
      const proofTop = await page.locator('#proof-totals').evaluate(node => node.getBoundingClientRect().top);
      await page.evaluate(async () => { const { mountPayoutChart } = await import('/src/features/growth/insights.js'); mountPayoutChart(); });
      assert.ok(Math.abs(await page.locator('#proof-totals').evaluate(node => node.getBoundingClientRect().top) - proofTop) <= 1, `legend/chart moved the strip by ${await page.locator('#proof-totals').evaluate(node => node.getBoundingClientRect().top) - proofTop}px`);
      const nextTop = () => page.locator('.analytics-kpis').evaluate(node => node.getBoundingClientRect().top);
      const initial = await nextTop();
      await page.evaluate(async () => {
        const { renderProofStrip } = await import('/src/features/proof/proof-totals.js');
        renderProofStrip({ analyticsSummary: { collectedLamports: 1e9, collections: 1, launches: 1 }, coinSolUsdPrice: 100 });
      });
      assert.ok(Math.abs(await nextTop() - initial) <= 1, `populated proof totals moved the KPIs by ${await nextTop() - initial}px`);
    } finally { await browser.close(); }
  });
  test(`featured loading, populated and empty states keep the next section still at ${width}px`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await fixture(page, section('<section class="home-featured"') + '<section id="after-featured">Latest launches</section>', 'overview');
      const top = () => page.locator('#after-featured').evaluate(node => node.getBoundingClientRect().top);
      const initial = await top();
      const loaded = await page.evaluate(async () => {
        const root = document.querySelector('.home-featured');
        const { createFeaturedScroller } = await import('/src/features/home/featured-view.js');
        window.scroller = createFeaturedScroller(root);
        window.scroller.render([{ mint: '11111111111111111111111111111111', name: 'A long project name for the featured rail', symbol: 'TEST', label: 'Paid listing' }], 'devnet');
        root.querySelector('[data-featured-status]').hidden = true;
        return document.querySelector('#after-featured').getBoundingClientRect().top;
      });
      assert.ok(Math.abs(loaded - initial) <= 1, `loading changed the next section by ${loaded - initial}px`);
      await page.evaluate(() => window.scroller.render([{ mint: '11111111111111111111111111111111', name: 'A long project name for the featured rail', symbol: 'TEST', label: 'Paid listing', bannerUri: 'https://layout.test/banner.svg' }], 'devnet'));
      assert.ok(Math.abs(await top() - initial) <= 1, `banner moved the next section by ${await top() - initial}px`);
      await page.evaluate(() => {
        window.scroller.render([], 'devnet');
        const status = document.querySelector('[data-featured-status]');
        status.hidden = false;
        status.textContent = 'Featured tokens are temporarily unavailable. Retrying shortly.';
      });
      assert.ok(Math.abs(await top() - initial) <= 1, 'empty/error state must preserve the rail space');
      await page.evaluate(() => { document.querySelector('[data-featured-status]').textContent = 'Your token could be here. Paid listings stay featured; promotions appear for 48 hours.'; });
      assert.ok(Math.abs(await top() - initial) <= 1, 'empty placement guidance preserves the rail space');
      const statusBox = await page.locator('[data-featured-status]').evaluate(node => ({ bottom: node.getBoundingClientRect().bottom, parentBottom: node.parentElement.getBoundingClientRect().bottom, height: node.getBoundingClientRect().height, font: getComputedStyle(node).font }));
      assert.ok(statusBox.bottom <= statusBox.parentBottom, `status copy stays inside its reserved row: ${JSON.stringify(statusBox)}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page overflow');
    } finally { await browser.close(); }
  });
}
