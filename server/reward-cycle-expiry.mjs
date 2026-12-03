import {readLockedRewardProjection} from './reward-locked-projection.mjs';
// Reward cycles that can never be fully paid release their unpaid commitment
// on-chain (expire_reward_cycle) once the program's grace period has passed.
import {expiryPlanHash} from './reward-expiry-attempt.mjs';

const PROTOCOL_OWNED_MANIFEST = /protocol-owned vault or PumpSwap liquidity pool/;

// Committed token recipients can be PDAs. Fresh expiry is limited to manifests
// blocked for a protocol-owned leaf.
export function unpayableCycleSchedule(row) {
  if (!row?.cycle || row.status !== 'blocked' || !Array.isArray(row.manifest?.leaves)) return false;
  return PROTOCOL_OWNED_MANIFEST.test(String(row.reason || ''));
}

// Release unpaid commitments after grace while preserving original custody.
export async function expireUnpayableCycles({ store, chain, now, selected = null, recoveryOnly = false, skipSavedAttempts = false }) {
  if (typeof chain.expireCycle !== 'function') return 0;
  const grace = Number(chain.cycleExpiryGraceSeconds);
  if (!recoveryOnly && (!Number.isSafeInteger(grace) || grace <= 0)) return 0;
  const rows = await readLockedRewardProjection(store, state => Object.values(state.schedules || {}).filter(row =>
    (selected === null || selected.has(row.id)) && (recoveryOnly ? row.expiryAttempt && row.status !== 'expired'
      : unpayableCycleSchedule(row) && now >= row.payoutAt + grace && (!skipSavedAttempts || !Object.hasOwn(row,'expiryAttempt')))));
  let expired = 0;
  for (const row of rows) {
    try {
      const result = await chain.expireCycle(row,{store,recoveryOnly});
      if(result?.expired!==true||result.expiryTransactionVerified!==true)
        throw new Error('Expiry needs attributed finalized transaction reconciliation; no new attempt authorized.');
      await store.transaction(state => {
        const saved=state.schedules?.[row.id];
        if(!saved||expiryPlanHash(saved)!==expiryPlanHash(row)||saved.expiryAttempt?.state!=='verified'
          ||saved.expiryAttempt.signature!==result.signature)throw new Error('Expiry schedule changed before attributed completion.');
        Object.assign(saved, { status:'expired',
        reason:'Unpayable cycle liability released; funds remain in the original vault and need custody reconciliation before reuse.',
        expiryVault:result.vault || null, expiryOriginalAuthority:result.originalAuthority || null,
        expiredUnpaidAmount:result.unpaidAmount, expirySignature:result.signature || null, expiredAt:new Date().toISOString() });
      });
      expired += 1;
    } catch (error) {
      await store.transaction(state => {
        const saved=state.schedules?.[row.id];
        if(saved&&expiryPlanHash(saved)===expiryPlanHash(row)){
          if(recoveryOnly&&!Object.hasOwn(saved,'expiryAttempt'))saved.expiryAttempt=structuredClone(row.expiryAttempt);
          saved.expiryError=String(error.message||error).slice(0,180);
        }
      });
    }
  }
  return expired;
}
