import { $, node, $$, tabs, disclose } from './dom.js';
import { openCoinRecord } from '../coin/records-navigation.js';
import { xProfileHandleFromUrl } from '../../../launch-social-url.js';
import {communityLink} from '../../../community-link.js';

// Tiny prices arrive as "$0.0₇3415"; subscript glyphs read like a comma in
// the price font, so the zero count is re-rendered as a real <sub> element.
function watchPriceSubscript(price) {
  if (!price) return;
  const SUB = '₀₁₂₃₄₅₆₇₈₉';
  const render = () => {
    const text = price.textContent || '';
    const match = /^(.*?0\.0)([₀-₉]+)(.*)$/.exec(text);
    if (!match) return;
    const count = [...match[2]].map(ch => SUB.indexOf(ch)).join('');
    const sub = document.createElement('sub'); sub.textContent = count;
    sub.setAttribute('aria-hidden', 'true');
    price.setAttribute('aria-label', `${match[1]}${'0'.repeat(Math.max(0, Number(count) - 1))}${match[3]}`);
    price.replaceChildren(match[1], sub, match[3]);
  };
  new MutationObserver(render).observe(price, { childList: true, characterData: true, subtree: true });
  render();
}

export function tokenPage() {
  const root=$('#coin-page');if(!root)return;
  watchPriceSubscript($('#coin-price', root));
  const revealMobileFocus = element => {
    if (!matchMedia('(max-width:700px)').matches) return;
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    const outline = parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset));
    const header = $('.topbar'), nav = $('.mobile-workspace-nav');
    const top = Math.max(0, header?.getBoundingClientRect().bottom || 0);
    const bottom = nav?.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight;
    if (box.height + 2 * outline > bottom - top) return;
    if (box.top - outline < top || box.bottom + outline > bottom) {
      // Reveal through the actual scroll ancestors, without a smooth-scroll delay.
      element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
    }
  };
  const layout=$('.coin-layout',root);
  const chart=$('.coin-chart-panel',root);const column=chart?.parentElement;
  if(column)column.prepend(chart);
  const hero=$('.coin-hero-card',root);
  const stats=$('.coin-stat-strip',root);
  if(hero&&stats)hero.append(stats);
  if(layout&&hero)hero.after(layout);
  const description=$('#coin-description',root);
  let heroAside;
  if(hero&&description){
    const artwork=node('div','coin-artwork');
    artwork.setAttribute('aria-hidden','true');
    const packageLabel=node('span','coin-artwork-package');packageLabel.id='coin-artwork-package';packageLabel.hidden=true;
    const artworkSymbol=node('span','coin-artwork-symbol','TOKEN');artworkSymbol.id='coin-artwork-symbol';
    artwork.append(packageLabel,artworkSymbol);
    hero.prepend(artwork);
    const symbolLabel=$('#coin-symbol',hero);
    const avatar=$('#coin-avatar',hero);
    const syncArtwork=()=>{
      artworkSymbol.textContent=symbolLabel?.textContent?.trim()||'TOKEN';
      const image=artwork.dataset.bannerUrl ? `url("${artwork.dataset.bannerUrl}")` : avatar?.style.backgroundImage;
      if(image&&image!=='none'){
        artwork.style.backgroundImage=`linear-gradient(0deg, #07130dc9, #07130d66), ${image}`;
        artwork.classList.add('has-image');
      }else{
        artwork.style.backgroundImage='';
        artwork.classList.remove('has-image');
      }
    };
    syncArtwork();
    if(symbolLabel)new MutationObserver(syncArtwork).observe(symbolLabel,{childList:true,characterData:true,subtree:true});
    if(avatar)new MutationObserver(syncArtwork).observe(avatar,{attributes:true,attributeFilter:['style']});
    new MutationObserver(syncArtwork).observe(artwork,{attributes:true,attributeFilter:['data-banner-url']});
    const about=node('div','coin-hero-about');about.id='coin-profile';
    about.addEventListener('focusin', event => {
      if (event.target.matches('[role="tab"],[role="tabpanel"]')) revealMobileFocus(event.target);
    });
    const aboutPanel=node('div','coin-profile-panel');
    const tagline=node('p','coin-profile-tagline');tagline.id='coin-profile-tagline';tagline.hidden=true;
    aboutPanel.append(tagline,description);
    // Fee allocation (Creator · Holders · X account) belongs with the token's About text.
    const feeRoute=$('#coin-fee-route',root);
    if(feeRoute)aboutPanel.append(feeRoute);
    const factRibbon=$('.coin-fact-ribbon',hero);
    if(factRibbon)aboutPanel.append(factRibbon);
    // Second half of the About tab: where the creator fees go for this token.
    const feeDistribution=$('#coin-fee-distribution',root);
    if(feeDistribution){aboutPanel.classList.add('coin-profile-about-panel');aboutPanel.append(feeDistribution);}
    const roadmapPanel=node('section','coin-profile-roadmap-section');roadmapPanel.id='coin-profile-roadmap-section';
    roadmapPanel.append(node('h3','','Project roadmap'));
    const roadmap=node('p','coin-profile-roadmap','No signed roadmap was provided for this token.');roadmap.id='coin-profile-roadmap';
    roadmapPanel.append(roadmap);
    const linksPanel=node('section','coin-profile-links');linksPanel.id='coin-profile-links';
    linksPanel.append(node('p','coin-profile-links-note','Project links come from signed launch metadata. Check the destination before connecting a wallet.'));
    const linksList=node('ul','coin-profile-links-list');linksList.id='coin-profile-links-list';linksPanel.append(linksList);
    about.append(aboutPanel,roadmapPanel,linksPanel);
    const selectProfile=tabs(about,[{key:'about',label:'About',panel:aboutPanel},{key:'roadmap',label:'Roadmap',panel:roadmapPanel},{key:'links',label:'Links',panel:linksPanel}],'Token profile');
    window.fundedSetCoinProfileMetadata=details=>{
      const text=typeof details?.roadmap==='string'?details.roadmap.trim():'';
      roadmap.textContent=text;
      selectProfile.setAvailable('roadmap',Boolean(text));
      linksList.replaceChildren();
      for(const [label,href] of [['Website',details?.website],['X',details?.twitter],['Telegram',details?.telegram],['Discord',details?.discord]]){
        if(typeof href!=='string'||!href.startsWith('https://'))continue;
        let host;
        try{host=new URL(href).hostname;}catch{continue;}
        const item=node('li');const link=node('a','',`${label} ↗`);
        link.href=href;link.target='_blank';link.rel='noopener noreferrer';
        const type=label.toLowerCase();
        const account = label === 'X' ? xProfileHandleFromUrl(href) : communityLink(href,type)?.fallback;
        const caption=node('small','',details?.communityNames?.[type] || account || host);
        item.append(link,caption);linksList.append(item);
      }
      selectProfile.setAvailable('links',linksList.childElementCount>0);
    };
    window.fundedSetCoinProfileMetadata({});
    heroAside=node('div','coin-hero-aside');
    heroAside.append(about);
    // Match the rendered identity → profile → stats sequence for keyboard users.
    hero.insertBefore(heroAside, stats || null);
    window.fundedRenderCoinPromotionBadge?.();
  }
  const chartPanel=$('.coin-chart-panel',root);
  const chartPath=$('#coin-price-path',chartPanel);
  if(chartPath){
    const toolbar=node('div','coin-chart-toolbar');
    chartPath.before(toolbar);
    const controls=node('div','coin-chart-metric-controls');
    const range=node('div','coin-chart-metric-group coin-chart-period-group');range.setAttribute('role','group');range.setAttribute('aria-label','Observed trade range');
    range.append(node('span','coin-chart-range-label','RANGE'));
    for(const value of ['5m','1h','6h','24h']){const button=node('button','',value);button.type='button';button.dataset.coinChartPeriod=value;button.setAttribute('aria-pressed',String(value==='24h'));range.append(button);}
    controls.append(range);
    for(const [label,attribute,choices,selected] of [
      ['Chart measure','coinChartMetric',[['mcap','Market cap'],['price','Price']],'mcap'],
      ['Chart currency','coinChartUnit',[['usd','USD'],['sol','SOL']],'usd']
    ]){
      const group=node('div','coin-chart-metric-group');group.setAttribute('role','group');group.setAttribute('aria-label',label);
      for(const [value,text] of choices){const button=node('button','',text);button.type='button';button.dataset[attribute]=value;button.setAttribute('aria-pressed',String(value===selected));group.append(button);}
      controls.append(group);
    }
    toolbar.append(controls);
  }
  const metrics=$('#coin-summary-dashboard',root);
  if(metrics){
    root.append(metrics);
    // Later modules append burns and holder rewards; keep this summary last.
    new MutationObserver(()=>{if(metrics.parentElement===root&&root.lastElementChild!==metrics)root.append(metrics);}).observe(root,{childList:true});
  }
  const trade=$('#trade-panel',root);
  const pulse=$('.coin-pulse-panel',root);
  const side=$('.coin-side-column',root);
  const curve=$('.coin-curve-track',root);
  const flow=$('.coin-flow',root);
  flow?.remove();
  // Migration progress lives in the coin header, under the price, instead of
  // a separate "Launch progress" panel beside the trade box.
  const priceLine=$('.coin-identity .coin-price-line',root);
  if(curve&&priceLine){curve.classList.add('coin-header-curve');curve.querySelector('span').textContent='to migration';priceLine.append(curve);}
  if(pulse&&trade)trade.after(pulse);
  const feeDistribution=$('#coin-fee-distribution',root);
  if(pulse&&feeDistribution)pulse.after(feeDistribution);
  const policy=$('.coin-policy-card',root);
  const distribution=$('#coin-account-distribution',root);
  if(side&&policy&&distribution){
    const holders=node('section','panel coin-holders-aside');
    holders.setAttribute('aria-labelledby','coin-holders-aside-title');
    const heading=node('div','coin-holders-aside-head');
    const title=node('h2','','Holder distribution');title.id='coin-holders-aside-title';
    const view=node('button','coin-holders-aside-link','View holders →');view.type='button';
    view.addEventListener('click',()=>openCoinRecord('holders'));
    heading.append(title,view);
    const status=node('p','coin-holders-aside-status','Checking verified holder wallets…');status.id='coin-holder-distribution-status';
    status.hidden=!distribution.hidden;
    holders.append(heading,distribution,status);
    policy.before(holders);
  }
  policy?.remove();
  // Preserve live nodes and listeners while making secondary evidence optional.
  // Trade volume is part of the trading workspace and stays visible.
  const slippage=$('#trade-slippage')?.closest('label');disclose(slippage,'Trade settings · slippage');
  const button=node('button','mobile-trade-open','Trade token');button.type='button';
  const tradeHeading = $('#coin-page-title', root);
  const syncTradeAction = () => {
    const unavailable = tradeHeading?.textContent?.trim() === 'Token data unavailable';
    button.classList.toggle('is-unavailable', unavailable);
    button.textContent = unavailable ? 'View trade status' : 'Trade token';
  };
  if (tradeHeading) new MutationObserver(syncTradeAction).observe(tradeHeading, { childList: true, characterData: true, subtree: true });
  syncTradeAction();
  button.addEventListener('focus', () => revealMobileFocus(button));
  const sheetBackground = new Map();
  const setSheet = open => {
    // Phones show the trade panel inline; "open" just brings it into view.
    if(open&&matchMedia('(max-width:700px)').matches){trade?.scrollIntoView({block:'start',behavior:'smooth'});return;}
    root.classList.toggle('trade-sheet-open',open);button.setAttribute('aria-expanded',String(open));
    if(open){
      for(let branch=trade;branch?.parentElement;branch=branch.parentElement){for(const sibling of branch.parentElement.children){if(sibling!==branch&&sibling.tagName!=='DIALOG'&&!sheetBackground.has(sibling)){sheetBackground.set(sibling,sibling.inert);sibling.inert=true;}}if(branch.parentElement===document.body)break;}
      trade?.setAttribute('role','dialog');trade?.setAttribute('aria-modal','true');trade?.setAttribute('aria-label','Trade token');trade?.setAttribute('tabindex','-1');trade?.focus();
    }
    else {for(const [element,inert] of sheetBackground)element.inert=inert;sheetBackground.clear();trade?.removeAttribute('role');trade?.removeAttribute('aria-modal');trade?.removeAttribute('aria-label');}
  };
  trade?.addEventListener('funded:trade-wallet-start',()=>setSheet(false));
  trade?.addEventListener('funded:trade-wallet-return',()=>{
    if(root.hidden||!matchMedia('(max-width:700px)').matches)return;
    setSheet(true);
    const connect=$('#trade-connect-wallet',trade);
    if(!connect?.hidden)connect?.focus();else $('#trade-amount',trade)?.focus();
  });
  button.addEventListener('click',()=>setSheet(!root.classList.contains('trade-sheet-open')));
  button.setAttribute('aria-controls','trade-panel');button.setAttribute('aria-expanded','false');
  const tradeActionAnchor=$('.coin-stat-strip',root);
  if(tradeActionAnchor)tradeActionAnchor.after(button);else root.append(button);
  const close=node('button','mobile-trade-close','Close trade');close.type='button';close.addEventListener('click',()=>{setSheet(false);button.focus();});trade?.prepend(close);
  window.addEventListener('hashchange',()=>setSheet(false));
  matchMedia('(max-width:700px)').addEventListener('change',()=>setSheet(false));
  trade?.addEventListener('keydown',event=>{
    if(!root.classList.contains('trade-sheet-open')||!matchMedia('(max-width:700px)').matches)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close.click();return;}
    if(event.key==='Tab'){const controls=$$('button,a,input,select,summary',trade).filter(el=>!el.disabled&&el.getClientRects().length);const first=controls[0],last=controls.at(-1);if(event.shiftKey&&(document.activeElement===first||document.activeElement===trade)){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
  });
}
