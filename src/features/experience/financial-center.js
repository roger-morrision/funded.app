import { financialRows } from './financial-model.js';
import { initializeReadyQueue } from './ready-queue.js';
import { rewardHistoryRows, readCreatorHistory,holderPayoutHistoryRoute } from './reward-history-model.js';
import { mountRewardHistoryControls } from './reward-history-controls.js';
import { renderFinancialRecords } from './financial-activity-view.js';
import {focusFilterRecovery} from '../shared/filter-recovery.js';
import {missingFinancialSources,financialEmptyMessage} from './financial-empty-state.js';
import { APP_NET } from '../shared/app-network.js';
const stages = ['Accrued', 'Awaiting approval', 'Funded', 'Processing', 'Verified'];
export function initializeFinancialCenter(app) {
  const parent = document.querySelector('#rewards-history-mine') || document.querySelector('#rewards-overview');
  if (!parent) return;
  const root = document.createElement('section'); root.id = 'financial-center'; root.className = 'flow-panel';
  root.setAttribute('aria-labelledby', 'financial-center-title');
  root.innerHTML = '<header class="financial-heading"><div><p class="eyebrow">Recorded activity</p><h2 id="financial-center-title">Rewards &amp; burns</h2><p>Your payments, creator approvals and public burn receipts.</p></div><button type="button" data-flow-refresh>Refresh activity</button></header><div class="financial-toolbar"><label>Status <select data-flow-filter><option value="all">All activity</option><option>Awaiting approval</option><option>Processing</option><option>Funded</option><option>Verified</option><option>Accrued</option></select></label><span data-flow-count></span><span data-flow-checked></span></div><p data-flow-status class="financial-status" role="status" aria-live="polite">Loading recorded activity…</p><div data-flow-rows></div><div class="financial-empty" data-flow-empty hidden><p data-flow-empty-title>No recorded activity loaded.</p><p data-flow-empty-note>Unavailable data is not a zero balance.</p><button type="button" data-flow-reset hidden>Show all activity</button></div><div class="financial-list-footer"><button type="button" data-flow-more hidden>Show more activity</button><small>Expand a record for evidence and full addresses.</small></div><details class="financial-help"><summary>Reward programs &amp; payment rules</summary><p>Active automatic routes handle saved-policy settlement and payouts. Manual approvals require the launch wallet. X sign-in is needed for X claims.</p><p data-flow-scope>Connect a wallet for personal rewards. Public protocol burns are shown here.</p><nav aria-label="Financial activity"><a href="#bonuses">Daily bonuses</a><a href="#airdrops">Airdrops</a><a href="#buybacks">Buyback &amp; burn</a><a href="#referrals">Referrals</a></nav></details><ol class="flow-stages">' + stages.map(stage => `<li>${stage}</li>`).join('') + '</ol><p class="flow-note">These are separate evidence stages. A cutoff determines eligibility; processing follows funding and verification. Daily top-three bonuses stay ranked until their window closes. Each trade can wake ready work.</p>';
  parent.append(root);
  root.querySelector('#financial-center-title').textContent = 'Recent wallet activity';
  root.querySelector('.financial-heading p:not(.eyebrow)').textContent = 'Verified payments and creator approvals for this wallet.';
  const scope = document.createElement('label'); scope.className = 'financial-scope-control';
  scope.innerHTML = 'Show <select data-flow-scope-filter aria-label="Activity scope"><option value="personal">My wallet activity</option><option value="protocol">Protocol activity · public</option></select>';
  root.querySelector('.financial-toolbar').prepend(scope);
  // On Rewards → History the Mine / All switch replaces this scope picker.
  if (parent.id === 'rewards-history-mine') scope.hidden = true;
  const scopeControl = scope.querySelector('select');
  const renderReady = initializeReadyQueue(root,app,group=>{
    scopeControl.value='personal';filterControl.value=`dashboard-${group}`;limit=10;render();
  });
  const ready = (rows,options) => {
    renderReady(rows,{cutoff:nextCutoff,...options,selected:filterControl.value,range:history.values()});
    root.querySelector('.ready-queue').hidden=scopeControl.value==='protocol';
    root.querySelector('.history-status-details').hidden=scopeControl.value==='protocol';
  };
  let request = 0, lastKey = '', lastAt = 0, rows = [], loading = false, limit = 10, hasLoaded = false, missingSources=[], nextCutoff=null;
  const expanded=new Set();
  const status = root.querySelector('[data-flow-status]'), list = root.querySelector('[data-flow-rows]');
  const refreshButton=root.querySelector('[data-flow-refresh]'),more=root.querySelector('[data-flow-more]');
  const empty=root.querySelector('[data-flow-empty]'),reset=root.querySelector('[data-flow-reset]'),filterControl=root.querySelector('[data-flow-filter]');
  for(const [key,label] of [['action','Needs action'],['automatic','Processing automatically'],['received','Received'],['waiting','Waiting for funding or checks']]){
    const option=document.createElement('option');option.value=`dashboard-${key}`;option.textContent=label;filterControl.append(option);
  }
  const history = mountRewardHistoryControls(root, () => { limit=10; render(); });
  const previous = document.createElement('button'); previous.type='button';previous.textContent='Previous page';
  more.before(previous);more.textContent='Next page';
  const pageStatus=document.createElement('span');pageStatus.setAttribute('role','status');more.after(pageStatus);
  function render({preserveRows=false}={}) {
    list.setAttribute('aria-busy',String(loading));
    refreshButton.disabled=loading;refreshButton.textContent=loading?'Refreshing…':'Refresh activity';
    more.disabled=loading;
    ready(rows,{checking:loading||!hasLoaded,missing:missingSources});
    if(preserveRows)return;
    const filter = filterControl.value;
    const personal = scopeControl.value === 'personal';
    for(const option of filterControl.options)if(option.value.startsWith('dashboard-'))option.disabled=!personal;
    const scoped = rows.filter(row => personal ? Boolean(app.connectedWalletAddress) && row.wallet === app.connectedWalletAddress : !row.wallet);
    const missing = missingSources.filter(source => personal ? source !== 'buybacks' : source === 'buybacks');
    const range=history.values();
    const selected = rewardHistoryRows(rows,app.connectedWalletAddress,{...range,scope:scopeControl.value,status:filter});
    limit=Math.min(limit,Math.max(10,Math.ceil(selected.length/10)*10));
    renderFinancialRecords(list,selected.slice(limit-10,limit),expanded,root.querySelector('#financial-center-title'),mint=>
      app.verifiedLaunchPolicyForMint?.(mint)||window.fundedVerifiedSearchCandidates?.(mint)?.find(row=>row.mint===mint&&!row.type));
    // "0 of 0" would repeat the empty-state message, so the count stays blank.
    root.querySelector('[data-flow-count]').textContent=loading?'':selected.length?`${limit-9}–${Math.min(limit,selected.length)} of ${selected.length} loaded records`:missing.length&&(!personal||app.connectedWalletAddress)?'Records unavailable':'';
    root.querySelector('.financial-list-footer').hidden=!selected.length||loading;
    // A status filter over zero loaded records only adds noise (common with no wallet connected).
    filterControl.closest('label').hidden=hasLoaded&&!loading&&!scoped.length&&filterControl.value==='all';
    more.hidden=false;more.disabled=loading||selected.length<=limit;previous.disabled=loading||limit<=10;
    pageStatus.textContent=selected.length?`Page ${limit/10} of ${Math.ceil(selected.length/10)}`:'';
    const active=document.activeElement,owned=empty.contains(active);
    empty.hidden=selected.length>0||loading||!hasLoaded||(personal&&!app.connectedWalletAddress&&range.type!=='holder');reset.hidden=filter==='all'&&range.type==='all'&&!range.query&&!range.from&&!range.to;
    const message=personal&&!app.connectedWalletAddress
      ? {kind:'disconnected',title:'Connect a wallet to see your activity.',note:'Your SOL payments and creator approvals appear here. Token claims are listed under Token airdrops.'}
      : financialEmptyMessage(scoped.length>0,missing);
    root.dataset.state=loading?'loading':!hasLoaded?'idle':selected.length?'ready':message.kind;
    root.querySelector('[data-flow-empty-title]').textContent=message.title;
    root.querySelector('[data-flow-empty-note]').textContent=message.note;
    status.hidden=personal&&!app.connectedWalletAddress;
    status.textContent = personal
      ? app.connectedWalletAddress ? `Wallet records · ${missing.length ? 'Unavailable: '+missing.join(', ')+'.' : 'Confirmed receipts and recorded approvals.'}` : 'Personal activity · no wallet connected.'
      : `Public protocol allocations and burns. These amounts are not your rewards.${missing.length ? ' Unavailable: buybacks.' : ''}`;
    root.querySelector('[data-flow-scope]').textContent = personal ? 'Only records belonging to the connected wallet are shown. Claims and eligibility remain in their program pages.' : 'Public protocol records. An allocation is not an executed buyback or payment.';
    const queue=root.querySelector('.ready-queue'); if(queue&& !personal)queue.hidden=true;
    if(owned&&empty.hidden&&(document.activeElement===active||document.activeElement===document.body)){const heading=root.querySelector('#financial-center-title');heading.tabIndex=-1;focusFilterRecovery(heading);}
    history.sync();
    history.setVisible(!personal||Boolean(app.connectedWalletAddress));
  }
  async function refresh(force = false) {
    // #rewards and #funded-holder-token-rewards are shared-link aliases for the payments route.
    if (document.hidden || !/^#(?:payments|rewards(?:\/|$)|funded-holder-token-rewards$)/.test(location.hash)) return;
    const wallet = app.connectedWalletAddress || '', key = wallet;
    if (loading || !force && lastKey === key && Date.now() - lastAt < 30000) return;
    lastKey = key; lastAt = Date.now(); const id = ++request;
    loading = true; render({preserveRows:hasLoaded}); ready([],{checking:!!wallet}); status.textContent = hasLoaded?'Refreshing activity… Showing previously loaded records.':'Loading recorded activity…';
    const read = path => app.apiRequest(path, { signal:AbortSignal.timeout(18000) }).catch(() => null);
    const [experience, burns, bonus] = await Promise.all([read(`/api/rewards/experience${wallet ? '?wallet=' + encodeURIComponent(wallet) : ''}`), read('/api/buyback/status'),read('/api/daily-bonus')]);
    if (id !== request || wallet !== (app.connectedWalletAddress || '')) return;
    const ownedAll = experience?.data?.wallet?.address === wallet ? (experience.data.wallet.rows || []).filter(row => row.creator) : [];
    const overviews = await readCreatorHistory(ownedAll,read,()=>id===request&&wallet===(app.connectedWalletAddress||''),
      (done,total)=>{status.textContent=`Checking creator launches: ${done} of ${total}…`;});
    if (!overviews) return;
    if (id !== request || wallet !== (app.connectedWalletAddress || '')) return;
    const missing=missingFinancialSources(experience,burns,overviews,wallet);
    if(experience?.data?.evidence?.status==='partial')missing.push('partial reward history');
    missingSources=missing;nextCutoff=bonus?.data?.cluster===APP_NET?bonus.data.nextCutoffAt:null;
    rows = financialRows({ experience:experience?.available ? experience.data : null, buybacks:burns?.available ? burns.data : null,
      overviews:overviews.filter(row => row?.available && row.data?.cluster === APP_NET).map(row => ({ ...row.data?.overview, mint:row.data?.mint })), wallet }); loading = false; hasLoaded = true; render();
    ready(rows,{missing,cutoff:bonus?.data?.cluster === APP_NET ? bonus.data.nextCutoffAt : null});
    window.dispatchEvent(new CustomEvent('funded:financial-center-data',{detail:{wallet,rows,missing,experience:experience?.data,buybacks:burns?.data,cutoff:bonus?.data?.cluster===APP_NET?bonus.data.nextCutoffAt:null}}));
    render();
    root.querySelector('[data-flow-checked]').textContent=`${missing.length?'Last attempted':'Updated'} ${new Date().toLocaleTimeString()}`;
  }
  filterControl.addEventListener('change', () => {limit=10;render();});
  scopeControl.addEventListener('change', () => {limit=10;filterControl.value='all';expanded.clear();ready(rows,{missing:missingSources});render();});
  reset.addEventListener('click',()=>{const owned=reset.contains(document.activeElement);filterControl.value='all';limit=10;history.reset();render();if(owned)focusFilterRecovery(filterControl);});
  const changePage=delta=>{limit+=delta;render();const heading=root.querySelector('#financial-center-title');heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});};
  more.addEventListener('click',()=>changePage(10));previous.addEventListener('click',()=>changePage(-10));
  root.querySelector('[data-flow-refresh]').addEventListener('click', () => void refresh(true));
  let historyLocation='';
  const selectHolderHistory=()=>{scopeControl.value='personal';expanded.clear();history.selectType('holder');};
  const syncHistoryRoute=()=>{
    if(historyLocation!==location.href){historyLocation=location.href;if(holderPayoutHistoryRoute(location.hash))selectHolderHistory();}
    void refresh();
  };
  window.addEventListener('funded:holder-payout-history',selectHolderHistory);
  window.addEventListener('funded:token-identities',event=>{
    if(event.detail?.mints?.some(mint=>rows.some(row=>row.mint===mint)))render();
  });
  window.addEventListener('hashchange',syncHistoryRoute);
  window.addEventListener('funded:route-change',syncHistoryRoute);
  // Wallet-state updates (and X claim summaries) fire this event even when the
  // wallet is unchanged; only a different wallet should reset these records.
  let identity = app.connectedWalletAddress || '';
  window.addEventListener('funded:reward-identity-change', () => { const wallet = app.connectedWalletAddress || ''; if (wallet === identity) return; identity = wallet; ++request; loading = false; rows = []; limit=10; hasLoaded=false; missingSources=[]; nextCutoff=null; expanded.clear(); render(); ready(rows,{checking:!!app.connectedWalletAddress}); root.querySelector('[data-flow-scope]').textContent=wallet?'Checking rewards for this wallet…':'';root.querySelector('[data-flow-checked]').textContent='';status.textContent = wallet ? 'Wallet changed. Loading activity for this wallet…' : 'Wallet disconnected. Loading public activity…'; void refresh(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  setInterval(() => void refresh(), 60000);syncHistoryRoute();
}
