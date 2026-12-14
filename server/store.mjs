import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { metadataStatement } from '../devnet-metadata.js';
import { createPostgresStore } from './postgres-store.mjs';
import { coinFeeActivity, routerFeeActivity } from './fee-activity.mjs';
import { createFileAuthStore } from './file-auth-store.mjs';
import { creatorDirectoryRecords, directoryPage } from './creator-directory.mjs';
import { scopedCreatorState, creatorWriteState, mutateCreatorState } from './creator-state.mjs';
import { selectReceiptCandidates } from './receipt-candidates.mjs';
import { creatorReceiptPage } from './receipt-history.mjs';
import { receiptBackfillPage } from './receipt-backfill.mjs';
import { scopedClaimState,mutateClaimState } from './claim-state.mjs';
import {scopedReferralClaimState,mutateReferralClaimState} from './referral-claim-state.mjs';
import { followingUpdatesPage } from './following-updates.mjs';
import { receiptWorkerOutcome } from './receipt-worker-status.mjs';
import { receiptRetentionOptions,expiredReceiptProofs,receiptRetentionResult } from './receipt-retention.mjs';

export function createStore(filePath = resolve(process.cwd(), 'data', 'funded-store.json'), databaseUrl = process.env.DATABASE_URL,postgresOptions={}) {
  if (databaseUrl) return createPostgresStore(databaseUrl,postgresOptions);
  let state = { version: 4, launches: {}, listings: {}, listingQuotes: {}, boostQuotes: {}, boostReceipts: {}, launchTierQuotes: {}, xPublicTradeShares: {}, settlements: {}, v3Settlements: {}, v3TokenBonusSources: {}, v3TokenBonusConversions: {}, v3TokenBonusScans: {}, v3MintAutomationInitializations: {}, v3CommunityFunding: {}, v3CreatorRewardFunding: {}, v3HolderRewardFunding: {}, v3CreatorWalletPayout: {}, v3ReferralPayouts: {}, v3OperationsPayout: {}, v3XClaims: {}, v3BuybackOrders: {}, obligations: {}, claims: {}, referralClaims: {}, payouts: {}, collections: {}, burnReceipts: {}, buybackOrders: {}, communityReserveReceipts: {}, launchReviews: {}, alerts: {}, xIntake: {}, marketActivity: {}, coinChats: {}, shareVisits: {}, referrals: { codes: {}, wallets: {}, attributions: {}, challenges: {} } };
  let loaded = false;
  let updateQueue = Promise.resolve();
  const rpcRates = new Map();
  let rpcWindowStart = null;

  async function load() {
    if (loaded) return state;
    try { state = { ...state, ...JSON.parse(await readFile(filePath, 'utf8')) }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    state.adminSettings ||= {};
    state.adminAudit ||= {};
    state.mainnetTrades ||= {};
    state.pairLaunches ||= {};
    state.mainnetTradeCursor ||= {};
    state.adminWithdrawalIntents ||= {};
    state.operationsPayoutRequests ||= {};
    state.adminJwtRevocations ||= {};
    state.adminWithdrawalRequests ||= {};
    state.outflowWatch ||= {};
    state.outflowAlerts ||= {};
    state.referralClaims ||= {};
    state.listings ||= {};
    state.listingQuotes ||= {};
    state.boostQuotes ||= {};
    state.boostReceipts ||= {};
    state.boostPayments ||= {};
    state.launchTierQuotes ||= {};
    state.launchServiceQuotes ||= {};
    state.launchSymbolReservations ||= {};
    state.xPublicTradeShares ||= {};
    state.collections ||= {};
    state.v3Settlements ||= {};
    state.v3TokenBonusSources ||= {};
    state.v3TokenBonusConversions ||= {};
    state.v3TokenBonusScans ||= {};
    state.v3MintAutomationInitializations ||= {};
    state.v3CommunityFunding ||= {};
    state.v3CreatorRewardFunding ||= {};
    state.v3HolderRewardFunding ||= {};
    state.v3CreatorWalletPayout ||= {};
    state.v3ReferralPayouts ||= {};
    state.appTradeReferralQuotes ||= {}; state.appTradeReferralReceipts ||= {};
    state.appTradeReferralPayments ||= {}; state.appTradeReferralScans ||= {};
    state.v3OperationsPayout ||= {}; state.v3PairedXClaims ||= {};
    state.v3XClaims ||= {};
    state.v3BuybackOrders ||= {};
    state.burnReceipts ||= {};
    state.buybackOrders ||= {};
    state.communityReserveReceipts ||= {};
    state.launchReviews ||= {};
    state.alerts ||= {};
    state.xIntake ||= {};
    state.marketActivity ||= {};
    state.coinChats ||= {};
    state.shareVisits ||= {};
    state.creatorProfiles ||= {};
    state.referrals ||= { codes: {}, wallets: {}, attributions: {}, challenges: {} };
    state.referrals.codes ||= {};
    state.referrals.wallets ||= {};
    state.referrals.attributions ||= {};
    state.referrals.challenges ||= {};
    state.version = Math.max(4, Number(state.version) || 1);
    loaded = true;
    return state;
  }

  async function save(nextState) {
    await mkdir(dirname(filePath), { recursive: true });
    const temp = `${filePath}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(nextState, null, 2), 'utf8');
    try {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try { await rename(temp, filePath); return; }
        catch (error) {
          if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 5) throw error;
          await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
        }
      }
    } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }

  return {
    async readDeveloperReleaseStatus(key) {
      const rows=(await load()).developerTokenReleases||{};
      return structuredClone({worker:rows.worker,[key]:rows[key]});
    },
    async readWatchlist(accountId, cluster) {
      return structuredClone((await load()).accountWatchlists?.[`${cluster}:${accountId}`] || { mints: [], imports: [] });
    },
    async updateWatchlist(accountId, cluster, mutator) {
      return this.update(current => {
        current.accountWatchlists ||= {};
        const key = `${cluster}:${accountId}`;
        return current.accountWatchlists[key] = mutator(current.accountWatchlists[key] || { mints: [], imports: [] });
      });
    },
    ...createFileAuthStore(`${filePath}.auth.json`),
    async health() { await load(); return true; },
    async readPurchaseCall(id) { return (await load()).purchaseCalls?.[id] || null; },
    async updateCoinChat(mint, mutator, {purchaseId=null}={}) {
      return this.update(state => {
        if(purchaseId&&state.purchaseCalls?.[purchaseId])return {status:409,error:'This purchase already has a call.'};
        state.coinChats ||= {};
        const messages = state.coinChats[mint] ||= [];
        const result = mutator(messages);
        if (result && typeof result.then === 'function') throw new Error('Chat mutations must be synchronous.');
        if(purchaseId&&result?.status===201)(state.purchaseCalls ||= {})[purchaseId]={id:purchaseId,mint};
        state.coinChats[mint] = messages.slice(-100);
        return result;
      });
    },
    async readFollowingUpdates(cluster,ids,after='') {const state=await load();return followingUpdatesPage(creatorDirectoryRecords(state,cluster),state.creatorProfiles||{},ids,after);},
    async readClaimState(id) {return scopedClaimState(await load(),id);},
    async readReferralClaimState(id) {return scopedReferralClaimState(await load(),id);},
    async updateReferralClaimState(id,mutator) {
      return this.update(async current=>{
        const scoped=scopedReferralClaimState(current,id),output=await mutateReferralClaimState(scoped,id,mutator);
        current.referralClaims[id]=scoped.referralClaims[id];
        if(scoped.payouts[`referral:${id}`])current.payouts[`referral:${id}`]=scoped.payouts[`referral:${id}`];
        return output;
      });
    },
    async updateClaimState(id,mutator) {
      return this.update(async current=>{const scoped=scopedClaimState(current,id),output=await mutateClaimState(scoped,id,mutator);
        if(scoped.claims[id])current.claims[id]=scoped.claims[id];
        if(scoped.payouts[`x:${id}`])current.payouts[`x:${id}`]=scoped.payouts[`x:${id}`];return output;});
    },
    async readReceiptBackfillPage(cluster,position) { return receiptBackfillPage(await load(),cluster,position); },
    async acquireReceiptBackfill(cluster,owner,leaseMs) {
      return this.update(current=>{current.receiptBackfill ||= {};const prior=current.receiptBackfill[cluster];
        if(prior?.owner&&prior.expiresAt>Date.now())return null;
        const row={owner,expiresAt:Date.now()+leaseMs,progress:prior?.progress||{},lastRun:prior?.lastRun||null};current.receiptBackfill[cluster]=row;return structuredClone(row.progress);});
    },
    async checkpointReceiptBackfill(cluster,owner,progress,leaseMs) {
      return this.update(current=>{const row=current.receiptBackfill?.[cluster];if(row?.owner!==owner||row.expiresAt<=Date.now())return false;
        row.progress=structuredClone(progress);row.expiresAt=Date.now()+leaseMs;return true;});
    },
    async releaseReceiptBackfill(cluster,owner) {
      return this.update(current=>{const row=current.receiptBackfill?.[cluster];if(row?.owner===owner){row.owner=null;row.expiresAt=0;}});
    },
    async readReceiptBackfillStatus(cluster) {return structuredClone((await load()).receiptBackfill?.[cluster]||null);},
    async recordReceiptBackfillOutcome(cluster,owner,outcome) {
      const clean=receiptWorkerOutcome(outcome);
      return this.update(current=>{const row=current.receiptBackfill?.[cluster];if(row?.owner!==owner||row.expiresAt<=Date.now())return false;row.lastRun=clean;return true;});
    },
    async readCreatorReceiptPage(id, cluster, after = '') { return creatorReceiptPage(await load(), id, cluster, after); },
    async readReceiptProofs(keys) { const proofs=(await load()).receiptProofs || {};return structuredClone(keys.map(key=>proofs[key]).filter(Boolean)); },
    async writeReceiptProofs(entries) { return this.update(current=>{current.receiptProofs ||= {};for(const entry of entries)current.receiptProofs[entry.key]=entry;}); },
    async pruneReceiptProofs(input) {
      const options=receiptRetentionOptions(input);
      const run=current=>{const rows=expiredReceiptProofs(current.receiptProofs,options),selected=rows.slice(0,options.limit);
        if(options.apply)for(const [key] of selected)delete current.receiptProofs[key];
        return receiptRetentionResult(options,selected.length,rows.length>options.limit,options.apply?selected.length:0);};
      return options.apply?this.update(run):run(await load());
    },
    async updateCreatorProfile(id, mutator) {
      return this.update(async current => {
        const scoped = creatorWriteState(current, id);
        const output = await mutateCreatorState(scoped, id, mutator);
        current.creatorProfiles ||= {};
        if (scoped.creatorProfiles[id]) current.creatorProfiles[id] = scoped.creatorProfiles[id];
        else delete current.creatorProfiles[id];
        return output;
      });
    },
    async readReceiptCandidates(cluster,options) { return selectReceiptCandidates(await load(), cluster,options); },
    async readCreatorState(id, cluster, options) { return scopedCreatorState(await load(),id,cluster,options); },
    async readCreatorDirectory({ cluster, ...options }) { return directoryPage(creatorDirectoryRecords(await load(), cluster), options); },
    async read() { return structuredClone(await load()); },
    async readLaunches({ limit = null, offset = 0, includeArchived = false } = {}) { const items = Object.values((await load()).launches || {}).filter(row=>includeArchived||!row.archivedAt); return limit == null ? items : items.slice(offset, offset + limit); },
    async readLaunch(mint) { return (await load()).launches?.[mint] || null; },
    async writeMetadata(record, image, imageType, banner = null, bannerType = null) {
      const metadataPath = `${filePath}.metadata.${record.mint}.json`;
      await mkdir(dirname(metadataPath), { recursive: true });
      try { await writeFile(metadataPath, JSON.stringify({ record, image: image?.toString('base64') || '', imageType, banner: banner?.toString('base64') || '', bannerType }), { encoding: 'utf8', flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const existing = JSON.parse(await readFile(metadataPath, 'utf8'));
      if (metadataStatement(existing.record) !== metadataStatement(record)) throw new Error('Immutable Devnet metadata already exists for this mint.');
      return existing.record;
    },
    async readMetadata(mint) {
      try { return JSON.parse(await readFile(`${filePath}.metadata.${mint}.json`, 'utf8')).record; }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async readMetadataImage(mint) {
      try { const entry = JSON.parse(await readFile(`${filePath}.metadata.${mint}.json`, 'utf8')); return entry.image ? { bytes: Buffer.from(entry.image, 'base64'), mime: entry.imageType } : null; }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async readMetadataBanner(mint) {
      try { const entry = JSON.parse(await readFile(`${filePath}.metadata.${mint}.json`, 'utf8')); return entry.banner ? { bytes: Buffer.from(entry.banner, 'base64'), mime: entry.bannerType } : null; }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async readHomeFeeInputs() {
      const { launches, collections } = await load();
      return { launches, collections };
    },
    async readPublicBuckets() { return structuredClone(await load()); },
    async readReferralClaimsForWallet(wallet) { return Object.values((await load()).referralClaims || {}).filter(item => item.recipientWallet === wallet); },
    async readCoinFeeActivity(mint, cluster) { const current = await load(); return coinFeeActivity(current.collections, current.settlements, mint, cluster); },
    async readRouterFeeActivity(router, cluster) { const current = await load(); return routerFeeActivity(current.collections, router, cluster); },
    async readCallouts(limit = 200) { return (await load()).callouts?.slice(-limit) || []; },
    async updateCallouts(mutator, limit = 500) {
      return this.update(state => {
        const callouts = state.callouts ||= [];
        const result = mutator(callouts);
        if (result && typeof result.then === 'function') throw new Error('Callout mutations must be synchronous.');
        state.callouts = callouts.slice(-limit);
        return result;
      });
    },
    async readRecentCoinChats(limit = 50) {
      return Object.values((await load()).coinChats || {}).flat()
        .filter(row => !['hidden','deleted'].includes(row.status))
        .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, Math.min(50, Math.max(1, limit)));
    },
    async readCoinChat(mint, limit = 50) { return (await load()).coinChats?.[mint]?.slice(-limit) || []; },
    async appendCoinChat(mint, message, limit = 100) { return this.update(current => { current.coinChats ||= {}; current.coinChats[mint] = [...(current.coinChats[mint] || []), message].slice(-limit); return message; }); },
    async update(mutator) {
      const operation = updateQueue.then(async () => { await load(); const draft = structuredClone(state); const result = await mutator(draft); await save(draft); state = draft; return result; });
      updateQueue = operation.catch(() => {});
      return operation;
    },
    async readMarketActivity(mint, cluster) { return (await load()).marketActivity[`${cluster}:${mint}`] || null; },
    async writeMarketActivity(mint, cluster, data) { await this.update(current => { current.marketActivity[`${cluster}:${mint}`] = data; }); },
    async chargeRpcRate(clientKey, units, limit, windowStart) {
      if (!Number.isSafeInteger(units) || !Number.isSafeInteger(limit) || units <= 0 || units > limit || !Number.isSafeInteger(windowStart)) return false;
      if (rpcWindowStart !== windowStart) { rpcRates.clear(); rpcWindowStart = windowStart; }
      const key = clientKey;
      const used = rpcRates.get(key) || 0;
      if (used + units > limit) return false;
      rpcRates.set(key, used + units);
      return true;
    },
    filePath,
  };
}
