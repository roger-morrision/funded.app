import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';

const wallet='2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP';
const other='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
const payments=shell.slice(shell.indexOf('<section class="section-block x-claim-page"'),shell.indexOf('<section class="capital-flow-section'));
const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('\n')+'<link rel="stylesheet" href="/automatic-rewards.css">';
async function setup(width,{connected=wallet,hash='#rewards',metadata='missing',creatorActions=false}={}){
 const browser=await chromium.launch(),page=await browser.newPage({viewport:{width,height:900}}),errors=[],identityRequests=[];
 page.setDefaultTimeout(5000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(route.request().url().startsWith('https://verified-artwork.test/'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="gold"/></svg>'});
  if(path==='/api/tokens/market'){identityRequests.push(route.request().url());return route.fulfill({json:{items:metadata==='market'?[{mint:other,symbol:'CACHED',name:'Cached coin',logoUri:'https://verified-artwork.test/coin.svg'}]:[]}});}
  if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body class="page-route product-experience-style page-route-payments"><main class="main-content" id="main-content"><section data-automatic-rewards aria-label="Reward distribution schedule"></section>${payments}</main></body></html>`});
  if(path.startsWith('/api/'))return route.fulfill({json:{cluster:'devnet',status:'unavailable',programs:[],schedules:[],tokens:[],launches:[]}});
  try{
   const body=await readFile(new URL('..'+path,import.meta.url),'utf8');
   return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:path.endsWith('.js')?body.replaceAll('import.meta.env.', '({}).').replace(/^import ['"][^'"]+\.css['"];\r?$/gm,''):body});
  }catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://holder-history.test/'+hash);
 await page.evaluate(async({wallet,other,connected,metadata,creatorActions})=>{
  document.documentElement.dataset.connectedWallet=connected;
  await import('/automatic-rewards-ui.js');
  const {rewards}=await import('/src/features/workspace/rewards.js');rewards();
  window.records={};for(const address of [wallet,other])window.records[address]=[{mint:other,payouts:[
   {kind:'holder',wallet:address,feeSourceVerified:true,signature:'1'.repeat(88),amountLamports:address===wallet?'123':'456',paidAt:'2026-12-08T01:00:00Z'},
   {kind:'creator',wallet:address,feeSourceVerified:true,signature:'2'.repeat(88),amountLamports:'789',paidAt:'2026-12-08T02:00:00Z'},
   {kind:'x',wallet:address,feeSourceVerified:true,signature:'3'.repeat(88),amountLamports:'999',paidAt:'2026-12-08T03:00:00Z'},
  ]}];
  if(creatorActions)window.records[wallet][0].creator=true;
  window.rewardApp={connectedWalletAddress:connected,
   verifiedLaunchPolicyForMint:()=>metadata==='verified'?{symbol:'VERIFIED',name:'Verified coin',imageUri:'https://verified-artwork.test/coin.svg'}:null,
   apiRequest:async path=>({available:true,data:path.includes('/experience')
   ?{cluster:'devnet',evidence:{status:'recorded-finalized-v3'},wallet:{address:window.rewardApp.connectedWalletAddress,rows:window.records[window.rewardApp.connectedWalletAddress]||[]}}
   :path.includes('/fee-activity')?{cluster:'devnet',mint:other,overview:{available:true,scope:'per-mint-v3',creatorWallet:wallet,
    pump:{status:'confirmed',accruedLamports:'800'},gates:{communityFunding:true},collections:[{signature:'4'.repeat(88),settlement:'finalized',
     allocationPlan:{status:'allocated-not-funded',protocol:{communityLamports:'234'},creatorDirected:{}}}]}}
   :path.includes('/buyback/')?{cluster:'devnet',pending:[],receipts:[]}:{cluster:'devnet'}})};
  window.setWallet=address=>{window.rewardApp.connectedWalletAddress=address;document.documentElement.dataset.connectedWallet=address;window.dispatchEvent(new Event('funded:reward-identity-change'));};
  const {initializeFinancialCenter}=await import('/src/features/experience/financial-center.js');initializeFinancialCenter(window.rewardApp);
  window.resolvePageRoute=(await import('/src/app/controllers/navigation.js')).createNavigationController({}).requestedPageRoute;
 },{wallet,other,connected,metadata,creatorActions});
 return {browser,page,errors,identityRequests};
}
for(const width of [320,390,900,1280])test(`holder schedule opens existing scoped History through native keyboard/click at ${width}px`,async()=>{
 const {browser,page,errors}=await setup(width);
 try{
  await page.locator('#rewards-row-holder > summary').click();
  const link=page.getByRole('link',{name:'View coin holder payout history',exact:true});await expect(link).toBeVisible();
  const gold=await page.locator('.rewards-page-header h1').evaluate(n=>getComputedStyle(n).color);
  assert.equal(await link.evaluate(n=>getComputedStyle(n).color),gold);
  await link.focus();await link.press('Enter');
  await expect(page).toHaveURL(/#payments\/activity\/holders$/);
  assert.equal(await page.evaluate(()=>window.resolvePageRoute()),'payments');
  await expect(page.getByRole('tab',{name:'History',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#rewards-history-mine')).toBeVisible();await expect(page.locator('#rewards-history-all')).not.toBeVisible();
  await expect(page.locator('[data-history-type]')).toHaveValue('holder');
  await expect(page.locator('.financial-record')).toHaveCount(1);await expect(page.locator('.financial-record')).toContainText('0.000000123');
  await expect(page.locator('.financial-record')).not.toContainText('creator SOL');
  await expect(page.getByRole('tab',{name:'History',exact:true})).toBeFocused();
  await page.getByRole('tab',{name:'Earnings',exact:true}).click();
  await link.click();await expect(page.getByRole('tab',{name:'History',exact:true})).toHaveAttribute('aria-selected','true');
  assert.equal(await page.locator('#financial-center').count(),1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no page overflow');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('holder history deep links retain wallet filtering across empty, disconnected and wallet changes',async()=>{
 const {browser,page,errors}=await setup(390,{connected:'',hash:'#payments/activity/holders'});
 try{
  await expect(page.getByRole('tab',{name:'History',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#rewards-history-mine')).toBeVisible();await expect(page.locator('[data-flow-empty-title]')).toBeVisible();
  await expect(page.locator('[data-flow-empty-title]')).toHaveText('Connect a wallet to see your activity.');
  await page.evaluate(address=>window.setWallet(address),wallet);await expect(page.locator('.financial-record')).toHaveCount(1);
  await expect(page.locator('.financial-record')).toContainText('0.000000123');
  await page.evaluate(address=>window.setWallet(address),other);await expect(page.locator('.financial-record')).toContainText('0.000000456');
  await expect(page.locator('.financial-record')).not.toContainText('0.000000123');
  await page.evaluate(()=>{window.records[window.rewardApp.connectedWalletAddress]=[];document.querySelector('[data-flow-refresh]').click();});
  await expect(page.locator('.financial-record')).toHaveCount(0);await expect(page.locator('[data-flow-empty-title]')).toHaveText('No recorded activity yet.');
  await page.evaluate(()=>window.setWallet(''));await expect(page.locator('[data-flow-empty-title]')).toHaveText('Connect a wallet to see your activity.');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

for(const width of [320,390,900,1280])test(`existing activity cards show verified coin artwork/symbol and distinct keyboard links at ${width}px`,async()=>{
 const {browser,page,errors}=await setup(width,{metadata:'verified',creatorActions:true});
 try{
  await page.getByRole('tab',{name:'History',exact:true}).click();
  const accrued=page.locator('.financial-record').filter({has:page.getByRole('heading',{name:'Uncollected creator fees',exact:true})});
  const funding=page.locator('.financial-record').filter({has:page.getByRole('heading',{name:'Fund community allocation',exact:true})});
  await expect(accrued).toHaveCount(1);await expect(funding).toHaveCount(1);
  for(const card of [accrued,funding]){
   await card.scrollIntoViewIfNeeded();await expect(card.locator('.financial-record-icon img')).toBeVisible();
   const layout=await card.evaluate(n=>{const logo=n.querySelector('.financial-record-icon').getBoundingClientRect(),copy=n.querySelector('.financial-record-copy').getBoundingClientRect(),value=n.querySelector('.financial-record-value').getBoundingClientRect();return{logo:{x:logo.x,y:logo.y,right:logo.right,width:logo.width},copy:{x:copy.x,y:copy.y,width:copy.width},value:{x:value.x,y:value.y},overflow:n.scrollWidth>n.clientWidth+1};});
   assert.equal(layout.logo.width,36);assert.ok(layout.copy.x>=layout.logo.right,'copy follows artwork');
   if(width<=700){assert.ok(layout.copy.width>=width-120,'mobile copy retains readable width');assert.equal(layout.value.x,layout.copy.x);assert.ok(layout.value.y>layout.copy.y);}
   assert.equal(layout.overflow,false,'card has no horizontal overflow');
   await expect(card.locator('.financial-record-token')).toHaveText('$VERIFIED');
   await expect(card.locator('.financial-record-token')).toHaveAttribute('href','/token/'+other);
   await card.locator('.financial-record-token').focus();await expect(card.locator('.financial-record-token')).toBeFocused();
   await card.locator('.financial-record-action').focus();await expect(card.locator('.financial-record-action')).toBeFocused();
   await card.locator('.financial-record-details > summary').press('Enter');await expect(card.locator('.financial-record-details')).toHaveAttribute('open','');
   await expect(card.locator('.financial-record-details')).toContainText(other);
  }
  await expect(accrued.locator('.financial-record-value')).toContainText('0.0000008 SOL');await expect(accrued).toHaveAttribute('data-stage','Accrued');
  await expect(funding.locator('.financial-record-value')).toContainText('0.000000234 SOL');await expect(funding).toHaveAttribute('data-stage','Awaiting approval');
  await page.screenshot({path:`tmp/holder-history-token-${width}.png`,fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('mobile activity identity and exact values remain accessible with text enlarged to 200%',async()=>{
 const {browser,page,errors}=await setup(320,{metadata:'verified',creatorActions:true});
 try{
  await page.getByRole('tab',{name:'History',exact:true}).click();await expect(page.locator('.financial-record')).toHaveCount(5);
  const before=await page.locator('.financial-record-value').allTextContents();
  await page.evaluate(()=>{
   const elements=[...document.querySelectorAll('#financial-center *')].map(node=>[node,parseFloat(getComputedStyle(node).fontSize)]);
   for(const [node,size]of elements)node.style.fontSize=(size*2)+'px';
  });
  assert.deepEqual(await page.locator('.financial-record-value').allTextContents(),before);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'200% text has no page overflow');
  for(const card of await page.locator('.financial-record').all()){
   await expect(card.locator('.financial-record-token')).toHaveText('$VERIFIED');
   assert.ok(await card.locator('.financial-record-value > strong').evaluate(node=>getComputedStyle(node).textOverflow!=='ellipsis'&&node.scrollWidth<=node.clientWidth+1),'exact amount remains fully visible');
  }
  await page.screenshot({path:'tmp/holder-history-token-320-text-200.png',fullPage:true});assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('batched identity cache upgrades fallback cards without replacing focused links or amounts',async()=>{
 const {browser,page,errors}=await setup(390,{metadata:'missing'});
 try{
  await page.getByRole('tab',{name:'History',exact:true}).click();
  const card=page.locator('.financial-record').first(),token=card.locator('.financial-record-token');
  await expect(token).toHaveText(other.slice(0,6)+'…'+other.slice(-4));
  await expect(card.locator('.financial-record-icon')).toHaveText(other.slice(0,2));
  const before=await card.locator('.financial-record-value').innerText();await token.focus();
  await page.evaluate(async mint=>{const {rememberTokenIdentity}=await import('/src/features/shared/token-identity.js');
   window.identityLink=document.activeElement;rememberTokenIdentity(mint,{symbol:'CACHED',name:'Cached coin',logoUri:'https://verified-artwork.test/coin.svg'});
   dispatchEvent(new CustomEvent('funded:token-identities',{detail:{mints:[mint]}}));},other);
  await expect(token).toHaveText('$CACHED');await expect(token).toBeFocused();assert.equal(await page.evaluate(()=>window.identityLink===document.activeElement),true);
  await expect(card.locator('.financial-record-icon img')).toBeVisible();assert.equal(await card.locator('.financial-record-value').innerText(),before);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a shared batched metadata read decorates multiple cards without per-card reads',async()=>{
 const {browser,page,errors,identityRequests}=await setup(390,{metadata:'market',creatorActions:true});
 try{
  await page.getByRole('tab',{name:'History',exact:true}).click();
  await expect(page.locator('.financial-record')).toHaveCount(5);
  for(const token of await page.locator('.financial-record-token').all())await expect(token).toHaveText('$CACHED');
  assert.equal(identityRequests.length,1);assert.equal(new URL(identityRequests[0]).searchParams.get('mints'),other);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('stale wallet responses cannot repopulate the holder filter and unavailable data stays unavailable',async()=>{
 const {browser,page,errors}=await setup(390,{hash:'#rewards/activity/holders'});
 try{
  assert.equal(await page.evaluate(()=>window.resolvePageRoute()),'payments');
  await expect(page.locator('.financial-record')).toContainText('0.000000123');
  await page.evaluate(other=>{
   const read=window.rewardApp.apiRequest;window.rewardApp.apiRequest=path=>path.includes('/experience')&&path.includes(other)
    ?new Promise(resolve=>{window.finishOldWallet=()=>resolve({available:true,data:{cluster:'devnet',evidence:{status:'recorded-finalized-v3'},wallet:{address:other,rows:window.records[other]}}});}):read(path);
   window.setWallet(other);
  },other);
  await expect(page.locator('.financial-record')).toHaveCount(0);
  await page.evaluate(wallet=>window.setWallet(wallet),wallet);await expect(page.locator('.financial-record')).toContainText('0.000000123');
  await page.evaluate(()=>window.finishOldWallet());await page.waitForTimeout(100);
  await expect(page.locator('.financial-record')).not.toContainText('0.000000456');await expect(page.locator('[data-history-type]')).toHaveValue('holder');
  await page.evaluate(()=>{window.rewardApp.apiRequest=async()=>({available:false,data:null});document.querySelector('[data-flow-refresh]').click();});
  await expect(page.locator('.financial-record')).toHaveCount(0);await expect(page.locator('[data-flow-empty-title]')).toHaveText('Activity data is unavailable.');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

for(const target of ['token','receipt'])test(`native keyboard opens the separate ${target} destination on an existing history card`,async()=>{
 const {browser,page}=await setup(390,{metadata:'verified',hash:'#payments/activity/holders'});
 try{
  const card=page.locator('.financial-record');await expect(card).toHaveCount(1);
  const token=card.locator('.financial-record-token'),receipt=card.locator('.financial-record-action');
  assert.notEqual(await token.getAttribute('href'),await receipt.getAttribute('href'));
  const action=target==='token'?token:receipt;await action.focus();await action.press('Enter');
  if(target==='token')await expect(page).toHaveURL(new RegExp('/token/'+other+'$'));
  else {await expect(page).toHaveURL(/receipt=/);const url=new URL(page.url());assert.equal(url.searchParams.get('wallet'),wallet);assert.equal(url.searchParams.get('mint'),other);assert.equal(url.hash,'#payments/activity');}
 }finally{await browser.close();}
});
