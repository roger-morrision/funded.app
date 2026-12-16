import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
const mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',signature='1'.repeat(88);
async function fixture(width=1280){
  const browser=await chromium.launch(),page=await browser.newPage({viewport:{width,height:900}});
  await page.route('https://launch.test/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/launches')return route.fulfill({contentType:'application/json',body:'[]'});
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<main id="main-content"><section id="launch"><input id="token-image"><div id="token-image-picker"></div><div id="launch-status"></div></section><section id="my-launches"><div class="portfolio-launches-heading"></div></section></main>'});
    let body;
    try{body=await readFile(new URL('..'+path,import.meta.url));}
    catch{try{body=await readFile(new URL('../public'+path,import.meta.url));}catch{return route.fulfill({status:404,body:''});}}
    return route.fulfill({contentType:path.endsWith('.css')?'text/css':path.endsWith('.woff2')?'font/woff2':'text/javascript',body});
  });
  await page.goto('https://launch.test/');return{browser,page};
}
test('launch registration recovery stays on Launch and survives refresh in Portfolio at 390px',async()=>{
  const {browser,page}=await fixture(390);
  try{
    await page.evaluate(({mint,signature})=>{
      localStorage.setItem('funded.launch.journal.v1',JSON.stringify([{id:'test-launch',mint,name:'TESTING 3',symbol:'TEST3',payer:mint,cluster:'devnet',state:'registration-pending',signature,events:[{step:'launch',state:'confirmed',signature}]}]));
      localStorage.setItem('funded.launch.'+mint,JSON.stringify({mint,creatorWallet:mint}));
    },{mint,signature});
    const mount=()=>page.evaluate(async()=>{await import('/adoption-ui.js');});
    await mount();
    const launchRecover=page.locator('#launch [aria-label="Unfinished launch receipts"]').getByRole('button',{name:'Verify and register existing launch'});
    const portfolioRecover=page.locator('#my-launches [aria-label="Unfinished launch receipts"]').getByRole('button',{name:'Verify and register existing launch'});
    await expect(launchRecover).toBeVisible();
    await expect(portfolioRecover).toBeVisible();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:launch-registration-state',{detail:{id:'test-launch',pending:true}})));
    await expect(launchRecover).toBeDisabled();
    await expect(portfolioRecover).toBeDisabled();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:launch-registration-state',{detail:{id:'test-launch',pending:false}})));
    await launchRecover.click();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:recovery-result',{detail:{id:'test-launch',pending:true,message:'Checking registration…'}})));
    await expect(launchRecover).toBeDisabled();
    await expect(portfolioRecover).toBeDisabled();
    await page.reload();await mount();
    await expect(portfolioRecover).toBeEnabled();
    await page.evaluate(async()=>{const {recordLaunchEvent}=await import('/launch-journal.js');recordLaunchEvent('test-launch',{state:'completed'});});
    await expect(page.locator('#launch [aria-label="Unfinished launch receipts"]')).toBeHidden();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"]')).toBeHidden();
  }finally{await browser.close();}
});
for(const state of ['prepared','awaiting-approval','broadcasting'])test(`private Standard ${state} journal survives a hard reload with its original recovery control`,async()=>{
 const {browser,page}=await fixture(390);
 try{
  await page.evaluate(async({mint,signature,state})=>{
   const {recordLaunchEvent}=await import('/launch-journal.js');
   recordLaunchEvent('reload-original',{state:'prepared',step:'custody-standard',mint,payer:mint,cluster:'devnet',name:'Reload',symbol:'RLD'});
   recordLaunchEvent('reload-original',{state,step:'custody-standard',...(state==='broadcasting'?{signature}:{})});
   localStorage.setItem('funded.custody-standard.'+mint,JSON.stringify({version:1,mint,creatorWallet:mint,status:state==='broadcasting'?'submitting':'prepared'}));
  },{mint,signature,state});
  await page.reload();await page.evaluate(async()=>{await import('/adoption-ui.js');});
  const panel=page.locator('#launch-page-recovery-panel');
  await expect(panel).toBeVisible();await expect(panel.getByRole('button',{name:'Verify and register existing launch'})).toBeEnabled();
  expect(await page.evaluate(state=>JSON.parse(localStorage.getItem('funded.launch.journal.v1'))[0].state===state,state)).toBe(true);
 }finally{await browser.close();}
});

for(const width of [1280,390])test(`ignoring a launch draft hides its reminder across reload while preserving uncertain original receipts at ${width}px`,async()=>{
  const {browser,page}=await fixture(width),pendingSignature='2'.repeat(88);
  try{
    const original=await page.evaluate(({mint,signature,pendingSignature})=>{
      const rows=[{id:'testing-six',mint,name:'Testing6',symbol:'TEST6',payer:mint,cluster:'devnet',state:'unknown',step:'developer-buy',signature:pendingSignature,updatedAt:'2026-12-11T00:00:00.000Z',events:[{step:'launch',state:'confirmed',signature},{step:'developer-buy',state:'unknown',signature:pendingSignature}]}];
      const text=JSON.stringify(rows);localStorage.setItem('funded.launch.journal.v1',text);
      localStorage.setItem('funded.launch.'+mint,JSON.stringify({mint,creatorWallet:mint}));
      window.recoveries=0;window.addEventListener('funded:recover-registration',()=>window.recoveries++);
      return text;
    },{mint,signature,pendingSignature});
    const css=(await Promise.all(['styles/clarity.css','styles/experience/projects.css','styles/experience/launch.css','styles/consistency.css','styles/design-system.css','styles/calm-ui.css'].map(file=>readFile(new URL('../'+file,import.meta.url),'utf8')))).join('\n');
    const mount=async()=>{await page.evaluate(async css=>{const style=document.createElement('style');style.textContent=css;document.head.append(style);await import('/adoption-ui.js');},css);};
    await mount();
    const reminder=page.locator('#launch-page-recovery-panel'),history=page.locator('#launch-recovery-panel');
    const ignore=reminder.getByRole('button',{name:'Ignore draft',exact:true});
    await expect(ignore).toBeVisible({timeout:1500});
    const size=await ignore.boundingBox();expect(size.height).toBeGreaterThanOrEqual(44);
    await ignore.click();
    await expect(reminder).toBeHidden();
    await expect(page.locator('#launch-page-recovery-panel + [role="status"]')).toBeFocused();
    await expect(history).toContainText(pendingSignature);
    await expect(history).toContainText('Registration does not settle a pending developer buy');
    await expect(history.getByRole('button',{name:'Verify and register existing launch'})).toBeEnabled();
    await expect(history.getByRole('link',{name:'Check original transaction'})).toHaveAttribute('href',`https://explorer.solana.com/tx/${signature}?cluster=devnet`);
    expect(await page.evaluate(()=>localStorage.getItem('funded.launch.journal.v1'))).toBe(original);
    expect(await page.evaluate(()=>window.recoveries)).toBe(0);
    await page.reload();await mount();
    await expect(reminder).toBeHidden();await expect(history).toContainText(pendingSignature);
    expect(await page.evaluate(()=>localStorage.getItem('funded.launch.journal.v1'))).toBe(original);
    await page.evaluate(async()=>{const {recordLaunchEvent}=await import('/launch-journal.js');recordLaunchEvent('testing-six',{state:'unknown',step:'developer-buy',signature:'3'.repeat(88)});});
    await expect(reminder).toBeVisible();
    await expect(reminder).toContainText('3'.repeat(88));
    await expect(history).toContainText(pendingSignature);
  }finally{await browser.close();}
});

test('an unsaved ignore preference leaves the draft reminder visible with its original receipts',async()=>{
  const {browser,page}=await fixture();
  try{
    const original=await page.evaluate(({mint,signature})=>{
      const text=JSON.stringify([{id:'testing-six',mint,payer:mint,cluster:'devnet',state:'unknown',signature,events:[{step:'launch',state:'unknown',signature}]}]);
      localStorage.setItem('funded.launch.journal.v1',text);
      Storage.prototype.setItem=()=>{throw Error('Storage unavailable');};
      return text;
    },{mint,signature});
    await page.evaluate(async()=>{await import('/adoption-ui.js');});
    const reminder=page.locator('#launch-page-recovery-panel');
    await reminder.getByRole('button',{name:'Ignore draft',exact:true}).click();
    await expect(reminder).toBeVisible();
    await expect(page.locator('#launch-page-recovery-panel + [role="status"]')).toContainText('could not be hidden');
    expect(await page.evaluate(()=>localStorage.getItem('funded.launch.journal.v1'))).toBe(original);
  }finally{await browser.close();}
});
test('an unregistered launch cannot open a launch success dialog',async()=>{
  const {browser,page}=await fixture();
  try{
    await page.evaluate(async({mint,signature})=>{const {showLaunchSuccess}=await import('/src/features/launch/success-dialog.js');showLaunchSuccess({mint,signature,name:'QA',symbol:'QA',registered:false});},{mint,signature});
    await expect(page.locator('#launch-success-dialog')).toHaveCount(0);
    await page.evaluate(async({mint,signature})=>{const {showLaunchSuccess}=await import('/src/features/launch/success-dialog.js');showLaunchSuccess({mint,signature,name:'QA',symbol:'QA',registered:true});},{mint,signature});
    await expect(page.locator('#launch-success-dialog')).toBeVisible();
  }finally{await browser.close();}
});
for(const width of [1280,900,390,320])test(`private Standard uncertain receipts retain original recovery controls without a registration draft at ${width}px`,async()=>{
 const {browser,page}=await fixture(width);
 try{
  await page.evaluate(({mint,signature})=>{
   localStorage.setItem('funded.launch.journal.v1',JSON.stringify([{id:'private-original',mint,name:'Standard',symbol:'STD',payer:mint,cluster:'devnet',state:'unknown',step:'custody-standard',signature,events:[{step:'custody-standard',state:'unknown',signature}]}]));
   localStorage.setItem('funded.custody-standard.'+mint,JSON.stringify({version:1,mint,creatorWallet:mint,signature,status:'submitting'}));
   window.recovered=[];addEventListener('funded:recover-registration',event=>window.recovered.push(event.detail));
  },{mint,signature});
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...html.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map(match=>match[1]);
  await page.evaluate(async styles=>{
   await Promise.all(styles.map(href=>new Promise((resolve,reject)=>{const link=document.createElement('link');link.rel='stylesheet';link.href=href;link.onload=resolve;link.onerror=()=>reject(Error('Missing stylesheet '+href));document.head.append(link);})));await import('/adoption-ui.js');
  },styles);
  const panel=page.locator('#launch-page-recovery-panel'),recover=panel.getByRole('button',{name:'Verify and register existing launch'});
  await expect(panel).toContainText('outcome is still uncertain');await expect(recover).toBeEnabled();
  expect((await recover.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await recover.click();await expect(recover).toBeDisabled();
  expect(await page.evaluate(()=>window.recovered)).toEqual([{id:'private-original',mint}]);
  expect(await page.evaluate(mint=>localStorage.getItem('funded.launch.'+mint),mint)).toBeNull();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const panels=await page.evaluate(()=>[...document.querySelectorAll('[aria-label="Unfinished launch receipts"]')].map(panel=>{
   const frame=getComputedStyle(panel.querySelector('.projects-empty-content'));
   return {heading:getComputedStyle(panel.querySelector('h3')).color,border:frame.borderTopWidth,borderStyle:frame.borderTopStyle};
  }));
  expect(panels[0]).toEqual(panels[1]);expect(panels[0].border).toBe('1px');expect(panels[0].borderStyle).toBe('solid');
  if(width===390)await page.screenshot({path:'tmp/devnet-standard-recovery-390.png',fullPage:true});
  await page.evaluate(mint=>{
   const rows=JSON.parse(localStorage.getItem('funded.launch.journal.v1'));delete rows[0].signature;rows[0].events=[{step:'custody-standard',state:'unknown'}];
   localStorage.setItem('funded.launch.journal.v1',JSON.stringify(rows));
   localStorage.setItem('funded.custody-standard.'+mint,JSON.stringify({version:1,mint,creatorWallet:mint,status:'prepared'}));
   dispatchEvent(new CustomEvent('funded:recovery-result',{detail:{id:'private-original',pending:false,message:'Original unsigned request retained.'}}));
   dispatchEvent(new Event('funded:journal'));
  },mint);
  await expect(panel.getByRole('link',{name:'Check original transaction'})).toHaveCount(0);await expect(recover).toBeEnabled();
 }finally{await browser.close();}
});
