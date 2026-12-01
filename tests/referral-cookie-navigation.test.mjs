import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

test('referral cookie survives real page navigation and reload without local storage', async () => {
  const browser = await chromium.launch({ headless:true });
  try {
    const page = await browser.newPage();
    await page.route('https://referrals.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('.js')) {
        const source = await readFile(new URL(`..${path}`,import.meta.url),'utf8');
        return route.fulfill({ contentType:'text/javascript', body:source });
      }
      return route.fulfill({ contentType:'text/html', body:'<a href="/explore">Explore</a><a href="/portfolio">Portfolio</a><a href="/referrals">Referrals</a>' });
    });
    await page.goto('https://referrals.test/?ref=FND-AAAAAAAA');
    await page.evaluate(async () => {
      const { captureFirstTouch } = await import('/referral-program.js');
      const { writeReferralAttribution } = await import('/src/features/referrals/attribution-storage.js');
      writeReferralAttribution('attribution',captureFirstTouch(null,new URLSearchParams(location.search).get('ref')));
      localStorage.clear();
    });
    for (const menu of ['Explore','Portfolio','Referrals']) {
      await page.getByRole('link',{ name:menu, exact:true }).click();
      await page.reload();
      const invite = await page.evaluate(async () => {
        const { readReferralAttribution } = await import('/src/features/referrals/attribution-storage.js');
        return readReferralAttribution('attribution');
      });
      assert.equal(invite.code,'FND-AAAAAAAA');
      assert.equal(invite.wallet,undefined);
    }
    const [cookie] = await page.context().cookies();
    assert.equal(cookie.name,'funded_referral_attribution');
    assert.equal(cookie.path,'/');
    assert.equal(cookie.secure,true);
    assert.equal(cookie.sameSite,'Lax');
  } finally { await browser.close(); }
});
