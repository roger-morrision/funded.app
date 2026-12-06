import { paginateHistory } from '../../../history-pagination.js';
import {updateReferralList} from '../../features/referrals/referral-list.js';
import {renderReferrer as renderReferrerView} from '../../features/referrals/referrer-view.js';
import { referralStatusLabel, referralClaimStatusLabel, isReferralSignInCancelled } from '../../../referral-status.js';
import { formatReferralLamports, readReferralHistory } from '../../../referral-amount.js';
import {claimReferralReward, claimReferralRewardsBatch} from '../../features/referrals/claim-reward.js';
import {claimReferralPool, referralPoolRow} from '../../features/referrals/pool-claim.js';
import { readReferralAttribution, writeReferralAttribution, clearReferralAttribution } from '../../features/referrals/attribution-storage.js';
// Dependencies and mutable application state are read live through appState.
export function createReferralsController(appState) {
  let authenticatedIdentity = null;
  let referrerWallet = null;
  // app-source: 232
  function getAppReferralAttribution(){
    try {
      const attribution = readReferralAttribution(appState.APP_REFERRAL_KEY);
      const walletAddress = appState.connectedWalletAddress;
      if (!attribution?.code || !appState.normalizeReferralCode(attribution.code)) return null;
      if (attribution.wallet && walletAddress && attribution.wallet !== walletAddress) return null;
      return { ...attribution, code: appState.normalizeReferralCode(attribution.code) };
    } catch { return null; }
  }
  // app-source-end

  // app-source: 233
  function trackReferralEvent(){ /* Referral activity is stored by the service. */ }
  // app-source-end

  // app-source: 234
  function captureAppReferral(){
    const query = new URLSearchParams(window.location.search);
    const code = query.get('ref')?.trim().toUpperCase();
    // First touch is per wallet: an invite already bound to another wallet on this
    // browser must not block a new invite link opened for a different wallet.
    const stored = appState.getAppReferralAttribution();
    const existing = code && stored?.wallet && stored.wallet !== appState.connectedWalletAddress ? null : stored;
    const attribution = appState.captureFirstTouch(existing, code, { ownCode: appState.getReferralCode() });
    if (!attribution) return appState.getAppReferralAttribution();
    if (!attribution.source && appState.normalizeReferralCode(code) === attribution.code) attribution.source = String(query.get('src') || 'direct').slice(0, 24);
    writeReferralAttribution(appState.APP_REFERRAL_KEY, attribution);
    appState.trackReferralEvent('referral_captured');
    return attribution;
  }
  // app-source-end

  const attributionSyncAttempted = new Set();
  // app-source: 235
  function bindAppReferralToWallet(){
    const attribution = appState.getAppReferralAttribution();
    const walletAddress = appState.connectedWalletAddress;
    if (!attribution || !walletAddress) return;
    const bound = appState.bindReferralAttribution(attribution, walletAddress, appState.getReferralCode());
    if (bound) {
      writeReferralAttribution(appState.APP_REFERRAL_KEY, bound); appState.trackReferralEvent('wallet_bound');
      // Record the invite on the server once per wallet and page session (one wallet signature).
      if (!bound.serverVerified && !attributionSyncAttempted.has(walletAddress)) {
        attributionSyncAttempted.add(walletAddress);
        void appState.syncServerReferralState({ register: false }).catch(() => attributionSyncAttempted.delete(walletAddress));
      }
    }
    else clearReferralAttribution(appState.APP_REFERRAL_KEY);
  }
  // app-source-end

  // app-source: 236
  // Signed-in wallet → its invite code (uses the sign-in session, no signature).
  const registering = new Map();
  const attributing = new Map();
  async function syncAttribution(session, attribution){
    const key = `${session.address}:${session.version}:${attribution.code}`;
    if (attributing.has(key)) return attributing.get(key);
    const task = (async () => {
      const prepared = await appState.apiRequest('/api/referrals/attribution/prepare', { method: 'POST', body: { wallet: session.address, code: attribution.code, source:attribution.source || 'direct' } });
      if (!prepared.available) throw new Error('Your referral could not be saved. Try again shortly.');
      appState.assertWalletSessionCurrent(session);
      const verified = await appState.apiRequest('/api/referrals/attribution/verify', { method: 'POST', body: { challengeId: prepared.data.challengeId, wallet: session.address, useWalletSession: true } });
      appState.assertWalletSessionCurrent(session);
      if (!verified.available) throw new Error('Your referral could not be saved. Try again shortly.');
      writeReferralAttribution(appState.APP_REFERRAL_KEY, { ...attribution, serverVerified: true });
      appState.trackReferralEvent('server_attribution_verified');
    })();
    attributing.set(key, task);
    try { await task; } finally { if (attributing.get(key) === task) attributing.delete(key); }
  }
  async function registerWallet(session, registrationKey){
    const walletAddress = session.address;
    const prepared = await appState.apiRequest('/api/referrals/registration/prepare', { method: 'POST', body: { wallet: walletAddress } });
    if (!prepared.available) throw new Error('Invite links are unavailable right now. Try again shortly.');
    appState.assertWalletSessionCurrent(session);
    const verified = await appState.apiRequest('/api/referrals/registration/verify', { method: 'POST', body: { challengeId: prepared.data.challengeId, wallet: walletAddress, useWalletSession: true } });
    appState.assertWalletSessionCurrent(session);
    if (!appState.normalizeReferralCode(verified.data?.code)) throw new Error('Invite link could not be created. Try again.');
    localStorage.setItem(registrationKey, JSON.stringify(verified.data)); localStorage.setItem(`funded.app.referral.code.${walletAddress}`, verified.data.code);
    appState.updateReferralLink();
  }
  // interactive=false (after sign-in) never prompts the wallet: it only uses an
  // existing sign-in session, so the invite link is ready before anyone asks.
  async function syncServerReferralState({ register = true, interactive = true } = {}){
    const session = appState.captureWalletSession();
    const walletAddress = session?.address;
    if (!session) return;
    try {
      const ready = await appState.ensureReferralSession(session, { interactive });
      if (!ready) {
        if (!interactive) return;
        throw new Error('Approve the free sign-in message in your wallet to get your invite link.');
      }
      const registrationKey = `${appState.REFERRAL_SERVER_KEY_PREFIX}${walletAddress}`;
      let registered = null;
      try { registered = JSON.parse(localStorage.getItem(registrationKey) || 'null'); } catch {}
      // A cached record without a valid code (e.g. from an older build) is re-registered.
      if (register && !appState.normalizeReferralCode(registered?.code)) await (registering.get(walletAddress) || (() => {
        const task = registerWallet(session, registrationKey).finally(() => registering.delete(walletAddress));
        registering.set(walletAddress, task); return task;
      })());
      const attribution = appState.getAppReferralAttribution();
      if (attribution?.code && attribution.wallet === walletAddress && !attribution.serverVerified) {
        await syncAttribution(session, attribution);
      }
    } catch (error) { appState.trackReferralEvent('server_referral_sync_failed', { reason: error.message }); throw error; }
  }
  // app-source-end

  // app-source: 237
  async function referralCodeForShare(){
    try {
      if (!appState.wallet) await appState.connectWallet();
      const session = appState.captureWalletSession();
      if (!session) throw new Error('Connect your wallet to share an invite.');
      await appState.syncServerReferralState();
      appState.assertWalletSessionCurrent(session);
      const registered = JSON.parse(localStorage.getItem(`${appState.REFERRAL_SERVER_KEY_PREFIX}${session.address}`) || 'null');
      const code = appState.normalizeReferralCode(registered?.code);
      if (!code) throw new Error('Invite link activation needs one wallet approval. Try again.');
      appState.updateReferralLink();
      // Activating a link also establishes sign-in. Replace the old sign-in
      // prompt and refresh this wallet's metrics without another approval.
      void appState.refreshReferralClaims().catch(() => {});
      return code;
    } catch (error) { appState.showToast(error.message || 'Invite link is unavailable.'); return ''; }
  }
  // app-source-end

  // app-source: 238
  async function ensureReferralSession(session, { interactive = false } = {}){
    if (!session?.address) throw new Error('Connect a wallet to view your referral dashboard.');
    const ready = await appState.walletSignIn.ensure(session, { interactive });
    appState.assertWalletSessionCurrent(session);
    const identity = `${session.address}:${session.version}`;
    if (ready && authenticatedIdentity !== identity) {
      authenticatedIdentity = identity;
      void appState.restoreWalletFavorites();
      window.dispatchEvent(new Event('funded:wallet-authenticated'));
      // Signed in: create this wallet's invite link now, with no extra approval.
      void appState.syncServerReferralState?.({ interactive: false })?.catch(() => {});
    } else if (!ready) authenticatedIdentity = null;
    appState.updateTokenChatComposerState();
    return ready;
  }
  // app-source-end

  // app-source: 239
function updateReferralStatus(state){
  const label = referralStatusLabel(state);
  document.documentElement.dataset.referralStatus = label;
  // The invite link button already asks for a wallet, so the header tag waits for one.
  document.querySelectorAll('#referral-command-center .section-state').forEach(node => { node.textContent = label; node.hidden = state === 'disconnected'; });
  if (document.body.classList.contains('page-route-referrals')) { const node = document.querySelector('#route-guide-state'); if (node) node.textContent = label; }
}

  function clearReferralMetrics({ payouts = true, network = true } = {}){
    if(network)updateReferralList(null);
    if (network) appState.renderShareInsights({ available:false });
    const values = { ...(payouts ? { 'referral-paid-total':'— SOL' } : {}),
      ...(network ? { 'referral-active-creators':'—', 'referral-conversion-rate':'—' } : {}) };
    for (const [id, value] of Object.entries(values)) {
      const node = document.querySelector(`#${id}`); if (node) node.textContent = value;
    }
  }


  function renderReferralClaimPrompt(title = 'Your payouts appear here', note = 'Get your invite link above to connect. Payout history stays private to your wallet.', approve = false){
    const panel = document.querySelector('#referral-claim-center');
    if (!panel) return;
    panel.hidden = false;
    const ledger = document.querySelector('#referral-ledger-list');
    if (ledger) ledger.hidden = true;
    panel.replaceChildren();
    const content = document.createElement('div');
    const eyebrow = document.createElement('span'); eyebrow.className = 'eyebrow'; eyebrow.textContent = 'Referral payouts';
    const heading = document.createElement('strong'); heading.textContent = title;
    const detail = document.createElement('small'); detail.textContent = note;
    content.append(eyebrow, heading, detail); panel.append(content);
    if (approve) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary-button'; button.textContent = 'Sign in with wallet';
      button.addEventListener('click', async () => { button.disabled = true; try { await appState.refreshReferralClaims({ interactive: true }); } finally { button.disabled = false; } });
      panel.append(button);
    }
  }
  // app-source-end

  // app-source: 240
  function renderReferralLedgerEmpty(title, note){
    const ledger = document.querySelector('#referral-ledger-list');
    if (!ledger) return;
    const empty = document.createElement('div'); empty.className = 'empty-state referral-empty-state';
    const heading = document.createElement('strong'); heading.textContent = title;
    const detail = document.createElement('small'); detail.textContent = note;
    empty.append(heading, detail); ledger.replaceChildren(empty);
    paginateHistory(ledger, {label:'Referral history', selector:'.referral-ledger-row', key:appState.connectedWalletAddress});
  }
  // app-source-end

  // app-source: 241
  function renderReferralActivityEmpty(title, note){
    const empty = document.querySelector('#referral-activity-list .empty-state');
    if (!empty) return;
    empty.hidden = false;
    const heading = empty.querySelector('strong');
    const detail = empty.querySelector('small');
    if (heading && detail) { heading.textContent = title; detail.textContent = note; }
  }
  // app-source-end

  // app-source: 242
  async function refreshReferralClaims({ interactive = false } = {}){
    const session = appState.captureWalletSession();
    const walletAddress = session?.address; const dashboard = document.querySelector('#referral-command-center');
    if (!dashboard) return;
    if (!session) { renderReferrer(null, 'disconnected'); return; }
    renderReferrer(null, 'checking');
    updateReferralStatus('checking');
    try {
      if (!await appState.ensureReferralSession(session, { interactive })) {
        if (appState.isWalletSessionCurrent(session)) {
          clearReferralMetrics();
          updateReferralStatus('verification');
          renderReferrer(null, 'verification');
          appState.renderReferralClaimPrompt('Sign in with wallet to view referral rewards', 'Approve one free sign-in message. Your session works across referrals and token discussions for one hour.', true);
          appState.renderReferralActivityEmpty('Wallet verification needed', 'Verify your wallet to check referral activity.');
          appState.renderReferralLedgerEmpty('Wallet verification needed', 'Verify your wallet to check payout receipts.');
        }
        return;
      }
    } catch (error) {
      if (appState.isWalletSessionCurrent(session)) {
        clearReferralMetrics();
        const cancelled = isReferralSignInCancelled(error);
        updateReferralStatus(cancelled ? 'cancelled' : 'unavailable');
        renderReferrer(null, cancelled ? 'verification' : 'unavailable');
        appState.renderReferralClaimPrompt(cancelled ? 'Wallet connected · sign-in cancelled' : 'Wallet connected · sign-in unavailable',
          cancelled ? 'The message was not signed. You can try again when ready. Signing in is free and does not move funds.' : 'We could not complete sign-in. Please try again shortly.', true);
        appState.renderReferralActivityEmpty('Sign in to see activity', 'Your wallet is connected. Sign in to view your private referral activity.');
        appState.renderReferralLedgerEmpty('Sign in to see receipts', 'Your wallet is connected. Sign in to view your reward history.');
      }
      return;
    }
    // Wait for storage, but keep existing rewards accessible if an invite fails.
    let attributionUnavailable = false;
    try { await appState.syncServerReferralState({ register:false, interactive:false }); }
    catch { attributionUnavailable = true; }
    if (!appState.isWalletSessionCurrent(session)) return;
    const [result, dashboardResult] = await Promise.all([
      appState.apiRequest(`/api/referral-claims?wallet=${encodeURIComponent(walletAddress)}`).catch(() => ({ available: false })),
      appState.apiRequest(`/api/referrals/dashboard?wallet=${encodeURIComponent(walletAddress)}`).catch(() => ({ available: false })),
    ]);
    if (!appState.isWalletSessionCurrent(session)) return;
    appState.renderShareInsights(dashboardResult);
    const referralAvailable = dashboardResult.available && dashboardResult.data?.wallet === walletAddress && Object.hasOwn(dashboardResult.data, 'referrer');
    const referrer = referralAvailable ? dashboardResult.data.referrer : null;
    renderReferrer(referrer, referralAvailable && (!attributionUnavailable || referrer) ? 'ready' : 'unavailable');
    updateReferralList(dashboardResult.available&&dashboardResult.data?.wallet===walletAddress?dashboardResult.data:null,'unavailable');
    if (dashboardResult.available) {
      const creators = Number(dashboardResult.data.networkCreators || 0);
      appState.renderReferralActivityEmpty(creators > 0 ? 'Network summary available' : 'No qualified activity yet', creators > 0
        ? `${creators} network creator${creators === 1 ? '' : 's'} reported. Individual activity is not available in this view.`
        : 'Activity shows up here once coins from people you referred start earning fees.');
    } else { clearReferralMetrics({ payouts:false }); appState.renderReferralActivityEmpty('Activity unavailable', 'The referral dashboard could not be loaded. Try again later.'); }
    if (dashboardResult.available) { const active = document.querySelector('#referral-active-creators'); if (active) active.textContent = String(dashboardResult.data.qualifiedCreators ?? '—'); const conversion = document.querySelector('#referral-conversion-rate'); if (conversion) conversion.textContent = dashboardResult.data.conversionRate == null ? '—' : `${dashboardResult.data.conversionRate}%`; }
    const history = result.available ? readReferralHistory(result.data?.claims) : null;
    if (!history) { clearReferralMetrics({ network:false }); updateReferralStatus('unavailable'); appState.renderReferralClaimPrompt('Referral payout history unavailable', 'We cannot verify payout receipts right now. Try again later.'); appState.renderReferralLedgerEmpty('Receipts unavailable', 'Payout receipts could not be loaded. Try again later.'); return; }
    const claims = history.claims;
    updateReferralStatus(claims.length ? 'recorded' : 'ready');
    const paidLamports = history.paidLamports;
    const paidNode = document.querySelector('#referral-paid-total'); if (paidNode) paidNode.textContent = `${formatReferralLamports(paidLamports)} SOL`;
    const ledger = document.querySelector('#referral-ledger-list');
    if (ledger) { ledger.hidden = false; ledger.replaceChildren(); if (!claims.length) appState.renderReferralLedgerEmpty('No payouts yet', 'Your referral payouts show up here once they are sent, each with a Solana receipt.'); }
    let panel = document.querySelector('#referral-claim-center');
    if (!panel) { panel = document.createElement('div'); panel.id = 'referral-claim-center'; panel.className = 'referral-dashboard'; panel.setAttribute('aria-live', 'polite'); dashboard.querySelector('.referral-kpi-grid')?.after(panel); }
    panel.replaceChildren(); panel.hidden = true;
    const note = document.querySelector('#referral-history-note');
    if (note) note.textContent = 'Claim available rewards with the earning wallet within 30 days of the fee settlement. Unclaimed rewards then expire, stay with the app operations wallet and cannot be reclaimed. Only paid receipts count toward received totals. Daily referrer bonuses are automatic.';
    if (note) {
      let banner = document.querySelector('#referral-expiry-banner');
      if (!banner) { banner = document.createElement('p'); banner.id = 'referral-expiry-banner'; banner.className = 'field-help'; banner.setAttribute('role', 'note'); note.after(banner); }
      const effectiveAt = Date.parse(result.data?.expiryEffectiveAt || '');
      const date = Number.isFinite(effectiveAt) ? new Date(effectiveAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '';
      const strong = document.createElement('strong');
      strong.textContent = !date ? '30-day claim rule: ' : effectiveAt > Date.now() ? `30-day claim rule starts ${date}: ` : `30-day claim rule in effect since ${date}: `;
      banner.replaceChildren(strong, document.createTextNode(date
        ? 'rewards not claimed within 30 days of their fee settlement expire and stay with the app operations wallet. Rewards already older than 30 days expire on that date.'
        : 'the start date has not been announced yet. It will be shown here before any reward expires.'));
    }
    const poolRow = referralPoolRow({ pool: result.data?.pool, format: formatReferralLamports, onClaim: async () => {
      try { const proof = await claimReferralPool({ session, ensureSession:s => appState.walletSignIn.ensure(s), assertCurrent:s => appState.assertWalletSessionCurrent(s), request:(...args) => appState.apiRequest(...args) });
        appState.showToast(proof.status === 'paid' ? 'Referral rewards paid.' : 'Referral payment is pending verification. Check again shortly.'); await refreshReferralClaims();
      } catch (error) { appState.showToast(error.message || 'Referral claim unavailable.'); } } });
    if (poolRow) ledger?.append(poolRow);
    const groups = new Map();
    for (const claim of claims) if (claim.status === 'claimable' && !claim.pooled) { const key = `${claim.mint}:${claim.level}`; groups.set(key, [...(groups.get(key) || []), claim]); }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const { mint, level: groupLevel } = group[0];
      const total = group.reduce((sum, item) => sum + BigInt(item.amountLamports || '0'), 0n);
      const batchRow = document.createElement('div'); batchRow.className = 'referral-ledger-row';
      const batchLabel = document.createElement('strong'); batchLabel.textContent = `Level ${groupLevel} · ${group.length} rewards · ${formatReferralLamports(total.toString())} SOL`;
      const batchActions = document.createElement('div'); batchActions.className = 'referral-receipt-actions';
      const batchButton = document.createElement('button'); batchButton.type = 'button'; batchButton.className = 'primary-button';
      batchButton.textContent = `Claim all in one transaction (${group.length})`;
      batchButton.addEventListener('click', async () => {
        batchButton.disabled = true; batchButton.textContent = 'Claiming rewards…';
        try {
          const proof = await claimReferralRewardsBatch({ session, mint, level: groupLevel, ensureSession:s => appState.walletSignIn.ensure(s),
            assertCurrent:s => appState.assertWalletSessionCurrent(s), request:(...args) => appState.apiRequest(...args) });
          appState.showToast(proof.status === 'finalized' ? `${proof.collections.length} referral rewards paid in one transaction.` : 'Referral payment is pending verification. Check again shortly.');
          await refreshReferralClaims();
        } catch (error) { appState.showToast(error.message || 'Referral claim unavailable.'); }
        finally { if (batchButton.isConnected) { batchButton.disabled = false; batchButton.textContent = `Claim all in one transaction (${group.length})`; } }
      });
      batchActions.append(batchButton); batchRow.append(batchLabel, batchActions); ledger?.append(batchRow);
    }
    for (const claim of claims.slice().reverse()) {
      const row = document.createElement('div'); row.className = 'referral-ledger-row';
      const label = document.createElement('div'), level = document.createElement('strong'), status = document.createElement('small');
      level.textContent = `Level ${claim.level}`; status.textContent = referralClaimStatusLabel(claim.status)
        + (claim.status === 'claimable' && claim.expiresAt ? ` · claim by ${new Date(claim.expiresAt).toLocaleDateString()}` : ''); label.append(level, status);
      const amount = document.createElement('b'); amount.textContent = `${formatReferralLamports(claim.amountLamports || '0')} ${claim.asset}`;
      const actions = document.createElement('div'); actions.className = 'referral-receipt-actions'; row.append(label, amount, actions);
      if(!claim.pooled&&['claimable','verification-pending'].includes(claim.status)){
        const button=document.createElement('button');button.type='button';button.className='primary-button';
        button.textContent=claim.status==='claimable'?'Claim reward':'Check pending claim';
        button.addEventListener('click',async()=>{
          button.disabled=true;
          try{
            button.textContent='Claiming reward…';
            const proof=await claimReferralReward({session,claim,ensureSession:s=>appState.walletSignIn.ensure(s),
              assertCurrent:s=>appState.assertWalletSessionCurrent(s),request:(...args)=>appState.apiRequest(...args)});
            claim.status=proof.status==='finalized'?'paid':'verification-pending';claim.payoutSignature=proof.signature;
            appState.showToast(proof.status==='finalized'?'Referral reward paid.':'Referral payment is pending verification. Check this claim again.');
            await refreshReferralClaims();
          }catch(error){appState.showToast(error.message||'Referral claim unavailable.');}
          finally{if(button.isConnected){button.disabled=false;button.textContent=claim.status==='claimable'?'Claim reward':'Check pending claim';}}
        });actions.append(button);
      }
      if (claim.status === 'paid' && claim.payoutSignature) {
        const proof = document.createElement('a'); proof.textContent = 'Transaction ↗'; proof.title = claim.payoutSignature;
        proof.href = appState.exploreExplorer(`tx/${encodeURIComponent(claim.payoutSignature)}`);
        proof.target = '_blank'; proof.rel = 'noopener noreferrer'; actions.append(proof);
        if (BigInt(claim.amountLamports) > 0n && !claim.pooled) {
          const sharePaid = document.createElement('button'); sharePaid.type = 'button'; sharePaid.className = 'secondary-button'; sharePaid.textContent = 'Share receipt';
          sharePaid.addEventListener('click', async () => {
            sharePaid.disabled = true;
            try {
              const { PublicKey } = await appState.getSolana();
              const transaction = await appState.connection.getParsedTransaction(claim.payoutSignature, { commitment:'finalized', maxSupportedTransactionVersion:0 });
              const keys = transaction?.transaction?.message?.accountKeys || [];
              const recipientIndex = keys.findIndex(entry => String(entry.pubkey || entry) === walletAddress);
              const before = transaction?.meta?.preBalances?.[recipientIndex];
              const after = transaction?.meta?.postBalances?.[recipientIndex];
              const router = String(appState.FEE_ROUTER_PROGRAM_ID || '');
              const routed = transaction?.transaction?.message?.instructions?.some(ix =>
                String(ix.programId || '') === String(router || ''));
              if (transaction?.meta?.err !== null || !routed || !Number.isSafeInteger(before)
                || !Number.isSafeInteger(after) || BigInt(after) - BigInt(before) !== BigInt(claim.amountLamports)
                || new PublicKey(walletAddress).toBase58() !== walletAddress)
                throw new Error('The finalized V3 payout transfer is not verified yet.');
              if (!appState.isWalletSessionCurrent(session)) return;
              const code = appState.registeredShareCode();
              appState.openShareComposer({ kind:'result', title:'Finalized referral payout on richpad.fun', text:`My ${appState.EXPLORE_NETWORK_LABEL} referral payout of ${formatReferralLamports(claim.amountLamports)} SOL is finalized. Check the receipt on richpad.fun.`, url: code ? appState.buildReferralUrl(code) : new URL('/#referrals', location.origin).toString(),
                result:{ verified:true, amount:Number(claim.amountLamports) / 1_000_000_000, asset:'SOL', receipt:claim.payoutSignature, receiptUrl:appState.exploreExplorer(`tx/${encodeURIComponent(claim.payoutSignature)}`), wallet:walletAddress, network:appState.EXPLORE_NETWORK_LABEL, period:'Finalized payout' } });
            } catch (error) { appState.showToast(error.message || 'Finalized payout verification is unavailable.'); }
            finally { sharePaid.disabled = false; }
          });
          actions.append(sharePaid);
        }
      }
      ledger?.append(row);
    }
    paginateHistory(ledger, {label:'Referral history', selector:'.referral-ledger-row', key:walletAddress});
  }
  // app-source-end

  // app-source: 243
  function getReferralCode(){
    const walletAddress = appState.connectedWalletAddress;
    if (!walletAddress) return '';
    const key = `funded.app.referral.code.${walletAddress}`;
    const saved = appState.normalizeReferralCode(localStorage.getItem(key));
    if (saved) return saved;
    const code = appState.createReferralCode();
    localStorage.setItem(key, code);
    return code;
  }
  // app-source-end

  // app-source: 244
  function updateReferralLink(){
    if (referrerWallet !== (appState.connectedWalletAddress || null)) renderReferrer(null, appState.connectedWalletAddress ? 'checking' : 'disconnected');
    const code = appState.getReferralCode();
    const value = code ? appState.buildReferralUrl(code) : 'Your link appears here';
    let registered = null;
    try { registered = JSON.parse(localStorage.getItem(`${appState.REFERRAL_SERVER_KEY_PREFIX}${appState.connectedWalletAddress}`) || 'null'); } catch {}
    document.querySelectorAll('[data-referral-link]').forEach(node => { node.textContent = value; node.dataset.referralRegistered = String(Boolean(code && registered?.code === code)); });
    // The button and help line already ask for a wallet, so the badge waits for one.
    const status = document.querySelector('#referral-link-status'); if (status) { status.hidden = !code; status.textContent = registered?.code === code ? 'Ready to share' : 'Activate link when sharing'; }
    const copy = document.querySelector('#referral-command-center [data-copy-referral-link]');
    if (copy) copy.textContent = !code ? 'Get invite link' : registered?.code === code ? 'Copy link' : 'Activate invite link';
    const shareReady=Boolean(code&&registered?.code===code);
    for(const button of document.querySelectorAll('#referral-share-native,#referral-copy-code')){
      const focused=button===document.activeElement;button.hidden=!shareReady;
      if(button.hidden&&focused)copy?.focus({preventScroll:true});
    }
    const help = document.querySelector('#referral-share-help');
    if (help) help.textContent = shareReady ? 'Invite creators with this link. Rewards depend on their collected and settled fees.' : code ? 'Approve a free sign-in message to activate your invite link.' : 'Connect your wallet, then approve one free sign-in message. No transaction.';
  }
  // app-source-end

  // app-source: 245
  function buildReferralUrl(code, source = ''){
    const url = new URL('/', window.location.origin);
    url.searchParams.set('ref', code);
    if (source) url.searchParams.set('src', source);
    return url.toString();
  }
  // app-source-end

  // app-source: 247
  void import('../../../share-tools.js').then(module => module.setShareReferralProvider(() => registeredShareCode())).catch(() => {});
  function registeredShareCode(){
    if (!appState.connectedWalletAddress) return '';
    try {
      const registered = JSON.parse(localStorage.getItem(`${appState.REFERRAL_SERVER_KEY_PREFIX}${appState.connectedWalletAddress}`) || 'null');
      return appState.normalizeReferralCode(registered?.code);
    } catch { return ''; }
  }
  // app-source-end

  // app-source: 248
  // "Referred by" line: the wallet whose link this wallet joined through.
  function renderReferrer(referrer, state = 'ready'){
    referrerWallet = appState.connectedWalletAddress || null;
    renderReferrerView(referrer, state);
  }
  async function openCoinShare(mint, symbol = 'Coin', name = ''){
    if (!appState.validateSolanaMint(mint).valid) return appState.showToast('A valid token mint is required to share.');
    const url = new URL(`/token/${encodeURIComponent(mint)}`, location.origin);
    const code = appState.registeredShareCode();
    if (code) url.searchParams.set('ref', code);
    const placeholder = /^(token data unavailable|loading token|coin|token)$/i;
    // Banner with logo and live figures, plus a prefilled post (editable before sharing).
    const { tokenBannerResult, tokenShareText } = await import('../../features/listing/listing-share.js');
    const banner = await tokenBannerResult(mint, { symbol: placeholder.test(symbol) ? '' : symbol, name: placeholder.test(name) ? '' : name, tag: 'Live on richpad.fun' }).catch(() => null);
    const label = String(banner?.name || name || symbol || 'Token').trim().slice(0, 60);
    appState.openShareComposer({ kind:'coin', title:`${banner?.symbol ? `$${banner.symbol}` : label} on richpad.fun`,
      text: tokenShareText({ symbol: banner?.symbol || '', name: label, mint }), url:url.toString(), network:appState.EXPLORE_NETWORK_LABEL,
      result: banner?.result || null });
  }
  // app-source-end

  return { updateReferralStatus, getAppReferralAttribution, trackReferralEvent, captureAppReferral, bindAppReferralToWallet, syncServerReferralState, referralCodeForShare, ensureReferralSession, renderReferralClaimPrompt, renderReferralLedgerEmpty, renderReferralActivityEmpty, refreshReferralClaims, getReferralCode, updateReferralLink, buildReferralUrl, registeredShareCode, openCoinShare };
}
