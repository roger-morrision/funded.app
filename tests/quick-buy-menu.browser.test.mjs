import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'vite';

const mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';
const richMint='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
async function fixture({rich=false}={}){
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
  const browser=await chromium.launch(),page=await browser.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/pump-trading.js*',route=>route.fulfill({contentType:'text/javascript',body:`
    export async function buildTradeTransaction(input){if(window.richMint===String(input.mint))throw Error('Bonding curve account not found');window.prepared.push({mint:String(input.mint),amount:input.amount});
      return{quoteMint:'So11111111111111111111111111111111111111112',quoteSymbol:'SOL',feePolicy:{},instructions:[],side:'buy',inputAmount:Number(input.amount),user:input.user};}
    export async function submitTrade(input){await input.provider.signTransaction({mint:input.mint,amount:input.amount});throw Error('User rejected fixture approval');}
  `}));
  await page.route('**/rich-market.js*',route=>route.fulfill({contentType:'text/javascript',body:`
    export async function buildRichTradeTransaction(input){window.prepared.push({mint:String(input.mint),amount:input.amount,cluster:input.cluster,poolAddress:input.poolAddress});
      const feePolicy={};if(input.tradeReferralQuoteProvider){const quoteAmountRaw=String(BigInt(Math.round(Number(input.amount)*1e9)));
        feePolicy.tradeReferralQuote=await input.tradeReferralQuoteProvider({trader:input.user.toBase58(),mint:String(input.mint),side:'buy',quoteMint:'So11111111111111111111111111111111111111112',quoteDecimals:9,quoteAmountRaw,feeRaw:String(BigInt(quoteAmountRaw)/100n),poolAddress:input.poolAddress});}
      return{quoteMint:'So11111111111111111111111111111111111111112',quoteSymbol:'SOL',feePolicy,instructions:[],side:'buy',inputAmount:Number(input.amount),user:input.user};}
  `}));
  await page.route(origin+'/quick-buy-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><main id="cards"></main></body></html>'}));
  await page.goto(origin+'/quick-buy-fixture');
  await page.evaluate(async({mint,rich})=>{
    globalThis.Buffer=(await import('/node_modules/.vite/deps/buffer.js')).default.Buffer;
    globalThis.global=globalThis;
    const {quickBuyMenuMarkup}=await import('/src/features/trade/quick-buy-menu.js');
    const {quickBuyLinksMarkup}=await import('/src/features/trade/quick-buy-presets.js');
    const {initializeDiscoveryIntent}=await import('/src/features/experience/discovery-intent.js');
    window.prepared=[];window.approvals=[];window.toasts=[];
    window.richMint=rich?mint:'';
    const provider={publicKey:{toBase58:()=>mint},signTransaction:async trade=>{window.approvals.push(trade);return trade;}};
    window.app={APP_CLUSTER:'devnet',EXPLORE_CLUSTER:'devnet',PROTOCOL_FUNDED_MINT:rich?mint:'',PROTOCOL_FUNDED_SWAP_POOL:'EKKUWqwbZKeq4hdth8kdYuHZBtvxDCu3kZahHATbba32',wallet:provider,connection:{getBalance:async()=>3280000000},
      captureWalletSession:()=>({address:mint,provider,version:1}),canSignTransactions:()=>true,
      assertWalletSessionCurrent:()=>{},getCoinMintAddress:()=>'',showToast:text=>window.toasts.push(text),
      apiRequest:async path=>path==='/api/service-fees'?{available:true,data:{cluster:'devnet',hash:'a'.repeat(64),revision:1,
        recipient:mint,tradeRecipient:mint,policy:{tradeBps:100,launchLamports:'20000000',proUsd:150,premierUsd:300,listingUsd:300},tradeReferrals:{enabled:false}}}:{available:true,data:{}}};
    const item={address:mint,symbol:'TEST'};
    document.querySelector('#cards').innerHTML=`<div id="asset-grid"><article class="asset-card" data-mint="${mint}">${quickBuyMenuMarkup(item,x=>x,quickBuyLinksMarkup(item,x=>x))}</article></div>`;
    // Core card navigation registers before optional Discovery intent in start.js.
    Object.assign(window.app,{coinRouteRequested:()=>false,walletRouteRequested:()=>false,exploreInitialLoadStarted:true});
    (await import('/src/app/startup/coin-navigation.js')).initializeCoinNavigation(window.app);
    initializeDiscoveryIntent(window.app);
  },{mint:rich?richMint:mint,rich});
  return{browser,page,errors,server};
}

test('Explorer Quick Buy menu prepares one trade and requests one wallet approval for each selected amount',async()=>{
  const {browser,page,errors,server}=await fixture();
  try{
    for(const amount of ['0.5','1','2']){
      await page.getByRole('button',{name:'Quick Buy TEST'}).click();
      await page.getByRole('link',{name:`Buy ${amount} SOL`,exact:true}).click();
      await expect.poll(()=>page.evaluate(()=>window.approvals.length)).toBe(['0.5','1','2'].indexOf(amount)+1)
        .catch(async error=>{throw new Error(error.message+'\n'+JSON.stringify({errors,state:await page.evaluate(async()=>({prepared:window.prepared,toasts:window.toasts,importError:await import('/src/features/trade/quick-buy.js').then(()=>null).catch(e=>e.stack||e.message)}))}));});
      await expect(page.getByRole('button',{name:'Quick Buy TEST'})).toHaveText('Quick Buy');
      assert.match(page.url(),/\/quick-buy-fixture$/,'preset clicks must not fall through to token-page navigation');
    }
    assert.deepEqual(await page.evaluate(()=>window.prepared),['0.5','1','2'].map(amount=>({mint,amount})));
    assert.deepEqual(await page.evaluate(()=>window.approvals),['0.5','1','2'].map(amount=>({mint,amount})));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await server.close();}
});
test('Quick Buy uses the activated RICH pool route before one wallet approval',async()=>{
  const {browser,page,errors,server}=await fixture({rich:true});
  try{
    await page.getByRole('button',{name:'Quick Buy TEST'}).click();
    await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.approvals.length)).toBe(1)
      .catch(async error=>{throw new Error(error.message+'\n'+JSON.stringify(await page.evaluate(()=>({prepared:window.prepared,toasts:window.toasts}))));});
    assert.deepEqual(await page.evaluate(()=>window.prepared),[{mint:richMint,amount:'0.5',cluster:'devnet',poolAddress:'EKKUWqwbZKeq4hdth8kdYuHZBtvxDCu3kZahHATbba32'}]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await server.close();}
});
test('Quick Buy prepares a native trade and requests one remote Phantom approval',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.evaluate(()=>{window.app.wallet.remoteMobile=true;});
    const toggle=page.getByRole('button',{name:'Quick Buy TEST'});
    await toggle.click();
    await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.approvals.length)).toBe(1);
    await expect(toggle).toHaveText('Quick Buy');
    assert.deepEqual(await page.evaluate(()=>({prepared:window.prepared,approvals:window.approvals})),{
      prepared:[{mint,amount:'0.5'}],approvals:[{mint,amount:'0.5'}]});
    assert.match(await page.evaluate(()=>window.toasts.at(-1)),/cancelled in the wallet/);
  }finally{await browser.close();await server.close();}
});
test('Quick Buy preserves an uncertain signed original and refuses another approval for the same wallet and mint',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.route('**/pump-trading.js*',route=>route.fulfill({contentType:'text/javascript',body:`
      export async function buildTradeTransaction(input){window.prepared.push(input.amount);return{quoteSymbol:'SOL',feePolicy:{}};}
      export async function submitTrade(input){await input.provider.signTransaction({});await input.onPrepared({signature:'2'.repeat(88),lastValidBlockHeight:123});throw Error('RPC connection interrupted after send');}
    `}));
    const toggle=page.getByRole('button',{name:'Quick Buy TEST'});
    await toggle.click();await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.toasts.at(-1))).toBe('RPC connection interrupted after send');
    await toggle.click();await page.getByRole('link',{name:'Buy 1 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.toasts.at(-1))).toMatch(/previous trade.*verification/i);
    assert.equal(await page.evaluate(()=>window.prepared.length),1);
    assert.equal(await page.evaluate(()=>window.approvals.length),1);
    assert.deepEqual(await page.evaluate(async()=>{
      const rows=(await import('/src/features/experience/trade-recovery-store.js')).readTradeRecovery();
      return rows.map(({signature,lastValidBlockHeight,broadcastUncertain,state})=>({signature,lastValidBlockHeight,broadcastUncertain,state}));
    }),[{signature:'2'.repeat(88),lastValidBlockHeight:123,broadcastUncertain:true,state:'pending'}]);
  }finally{await browser.close();await server.close();}
});
test('remote Quick Buy requires durable recovery before send and allows retry after a storage refusal',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.route('**/pump-trading.js*',route=>route.fulfill({contentType:'text/javascript',body:`
      export async function buildTradeTransaction(input){window.prepared.push(input.amount);return{quoteSymbol:'SOL',feePolicy:{}};}
      export async function submitTrade(input){await input.provider.signTransaction({});await input.onPrepared({signature:'3'.repeat(88),lastValidBlockHeight:123});window.sends++;return{signature:'3'.repeat(88)};}
    `}));
    await page.evaluate(()=>{
      window.sends=0;window.app.wallet.remoteMobile=true;
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){if(key.startsWith('funded.trade-recovery.'))throw Error('Storage unavailable');return write.call(this,key,value);};
      window.restoreTradeStorage=()=>{Storage.prototype.setItem=write;};
    });
    const toggle=page.getByRole('button',{name:'Quick Buy TEST'});
    await toggle.click();await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.toasts.at(-1))).toMatch(/recovery.*saved.*nothing was submitted/i);
    assert.equal(await page.evaluate(()=>window.sends),0);
    await page.evaluate(()=>window.restoreTradeStorage());
    await toggle.click();await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.sends)).toBe(1);
    assert.equal(await page.evaluate(()=>window.approvals.length),2);
  }finally{await browser.close();await server.close();}
});
test('ported Quick Buy keeps Preparing feedback on its originating button and restores it after cancel or preparation failure',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.evaluate(()=>{const request=window.app.apiRequest;window.app.apiRequest=async(...args)=>{
      if(args[0]==='/api/service-fees')await new Promise((resolve,reject)=>{window.releasePreparation=resolve;window.failPreparation=reject;});return request(...args);};});
    const toggle=page.locator('[data-quick-buy-toggle]');
    await toggle.click();await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect(toggle).toHaveText('Preparing buy…');assert.equal(await page.evaluate(()=>window.approvals.length),0);
    await page.evaluate(()=>window.releasePreparation());await expect.poll(()=>page.evaluate(()=>window.approvals.length)).toBe(1);
    await expect(toggle).toHaveText('Quick Buy');assert.equal(await page.evaluate(()=>window.prepared.length),1);
    await toggle.click();await page.getByRole('link',{name:'Buy 1 SOL',exact:true}).click();await expect(toggle).toHaveText('Preparing buy…');
    await page.evaluate(()=>window.failPreparation(new Error('Fee read unavailable')));await expect(toggle).toHaveText('Quick Buy');
    assert.equal(await page.evaluate(()=>window.approvals.length),1);assert.equal(await page.evaluate(()=>window.toasts.at(-1)),'Fee read unavailable');
  }finally{await browser.close();await server.close();}
});

test('Quick Buy button follows preparation wallet approval and confirmation before restoring its label',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.route('**/pump-trading.js*',route=>route.fulfill({contentType:'text/javascript',body:`
      export async function buildTradeTransaction(input){window.prepared.push({mint:String(input.mint),amount:input.amount});return{quoteMint:'So11111111111111111111111111111111111111112',quoteSymbol:'SOL',feePolicy:{},instructions:[],side:'buy',inputAmount:Number(input.amount),user:input.user};}
      export async function submitTrade(input){input.onStatus('Waiting for wallet approval…');await input.provider.signTransaction({});input.onStatus('Wallet signed. Submitting trade to Solana…');await new Promise(resolve=>window.releaseSubmission=resolve);input.onStatus('Confirming trade on Solana…');await new Promise(resolve=>window.releaseConfirmation=resolve);return{signature:'fixture-only',confirmedAt:new Date().toISOString()};}
    `}));
    await page.evaluate(()=>{
      const request=window.app.apiRequest;window.app.apiRequest=async(...args)=>{if(args[0]==='/api/service-fees')await new Promise(resolve=>window.releasePreparation=resolve);return request(...args);};
      window.app.wallet.signTransaction=async()=>{window.approvals.push('requested');await new Promise(resolve=>window.releaseApproval=resolve);return{};};
    });
    const button=page.locator('[data-quick-buy-toggle]');
    await button.click();await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click();
    await expect(button).toHaveText('Preparing buy…');assert.equal(await page.evaluate(()=>window.approvals.length),0);
    await expect(button).toHaveAccessibleName('Preparing buy… $TEST');
    await page.evaluate(()=>window.releasePreparation());
    await expect(button).toHaveText('Approve in wallet…');assert.equal(await page.evaluate(()=>window.approvals.length),1);
    await expect(button).toHaveAccessibleName('Approve in wallet… $TEST');
    await page.evaluate(()=>window.releaseApproval());
    await expect(button).toHaveText('Confirming buy…');assert.equal(await page.evaluate(()=>window.toasts.length),0);
    await expect(button).toHaveAccessibleName('Confirming buy… $TEST');
    await page.evaluate(()=>window.releaseSubmission());await expect(button).toHaveText('Confirming buy…');
    await page.evaluate(()=>window.releaseConfirmation());await expect(button).toHaveText('Quick Buy');
    await expect(button).toHaveAccessibleName('Quick Buy TEST');
    assert.equal(await page.evaluate(()=>window.approvals.length),1);
    assert.match(await page.evaluate(()=>window.toasts[0]),/^Bought \$TEST/);
  }finally{await browser.close();await server.close();}
});
test('modified and middle preset clicks leave native review-link defaults uncancelled without preparing a trade',async()=>{
  const {browser,page,server}=await fixture();
  try{
    await page.evaluate(()=>{window.nativePresetEvents=[];const observe=event=>{
      if(!event.target.closest('[data-quick-buy-menu] a[data-review-amount]'))return;
      window.nativePresetEvents.push({type:event.type,button:event.button,ctrlKey:event.ctrlKey,cancelled:event.defaultPrevented});
      event.preventDefault(); // Observe the app's decision, then keep the test in its fixture.
    };document.addEventListener('click',observe);document.addEventListener('auxclick',observe);});
    await page.getByRole('button',{name:'Quick Buy TEST'}).click();
    for(const options of [{modifiers:['Control']},{button:'middle'}]){
      await page.getByRole('link',{name:'Buy 0.5 SOL',exact:true}).click(options);
    }
    assert.equal(await page.evaluate(()=>window.prepared.length),0);assert.equal(await page.evaluate(()=>window.approvals.length),0);
    assert.deepEqual(await page.evaluate(()=>window.nativePresetEvents),[{type:'click',button:0,ctrlKey:true,cancelled:false},{type:'auxclick',button:1,ctrlKey:false,cancelled:false}]);
  }finally{await browser.close();await server.close();}
});
test('configured RICH Quick Buy preserves interactive wallet authentication and the pool-bound referral quote',async()=>{
  const {browser,page,errors,server}=await fixture({rich:true});
  try{
    await page.evaluate(()=>{
      const request=window.app.apiRequest,policy={version:'app-trade-referrals-v1',denominator:'10000000',levelUnits:['60000','25000','15000']};
      window.sessionChecks=[];window.quoteRequests=[];
      window.app.ensureReferralSession=async(session,options)=>{window.sessionChecks.push({address:session.address,interactive:options.interactive});return true;};
      window.app.apiRequest=async(path,options)=>{
        if(path==='/api/service-fees'){const response=await request(path,options);response.data.tradeReferrals={enabled:true,referralVault:window.richMint,policy,policyRevision:1};return response;}
        if(path==='/api/trade-referrals/quote'){const body=options.body;window.quoteRequests.push(body);return {available:true,data:{...body,
          id:'quick-rich-quote',cluster:'devnet',tradeBps:100,treasury:window.richMint,referralVault:window.richMint,
          treasuryRaw:body.feeRaw,referralRaw:'0',upline:[],levels:[],policy,policyRevision:1,
          createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}};}
        return request(path,options);
      };
    });
    await page.getByRole('button',{name:'Quick Buy TEST'}).click();
    await page.getByRole('link',{name:'Buy 1 SOL',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.approvals.length)).toBe(1);
    assert.deepEqual(await page.evaluate(()=>window.sessionChecks),[{address:richMint,interactive:true}]);
    const quotes=await page.evaluate(()=>window.quoteRequests);assert.equal(quotes.length,1);
    assert.equal(quotes[0].poolAddress,'EKKUWqwbZKeq4hdth8kdYuHZBtvxDCu3kZahHATbba32');
    assert.equal(quotes[0].quoteAmountRaw,'1000000000');assert.deepEqual(errors,[]);
  }finally{await browser.close();await server.close();}
});
