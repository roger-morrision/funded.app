// A primary-resident scan consumes finalized RPC evidence using its owned connection.
// This capability authorizes only the exact checkpoint produced in that transaction.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createAppTradeReferralBackfill,appTradeReferralQuoteHash} from './app-trade-referral-backfill.mjs';
import {createAppTradeReferralService} from './app-trade-referral-service.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
import {requireOwnedPostgresGenerationState} from './postgres-store.mjs';
import {selectedTradeReferralPolicy,assertPrivateTradeReferralRole} from './custody-trade-referrals.mjs';

const checkpoints=new WeakMap();

export function requirePrivateTradeScanCheckpoint({state,key,row}){
 const saved=checkpoints.get(row);
 assert(saved?.state===state&&row.quoteId===key&&same(row,saved.job),'Exact private trade scan required.');
 requireOwnedPostgresGenerationState(state,saved.store);
}

export function createPrivateTradeReferralBackfill(custodyResident){
 const {store,generation}=requireDevnetGenerationCustodyResident(custodyResident);
 const owner=requireDevnetGenerationAdmission(generation),{context}=owner,{connection,env}=context;
 assert(context.custodyBootstrap&&!context.priceBootstrap&&context.store===store);
 const enabled=env.FUNDED_APP_TRADE_REFERRALS_ENABLED==='true';
 const service=createAppTradeReferralService({store,generation,connection,cluster:'devnet'});
 const assertCurrent=async()=>{
  const pin=selectedTradeReferralPolicy(owner);
  await assertPrivateTradeReferralRole(custodyResident,pin);
  generation.assertStoreBindings({store});
  await custodyResident.assertCurrent();
 };
 const privateScanner={
  assertCurrent,
  async assertArchive(quote){
   const first=await connection.getFirstAvailableBlock();
   assert(Number.isSafeInteger(first)&&first>=0&&first<=quote.nativePreparationSlot,'Quote-window history is unavailable.');
   return first;
  },
  async checkpoint(quote,saved,job){
   await assertCurrent();
   await store.update(state=>{
    assertDevnetGenerationStateCurrent(context,state);
    assert(same(state.appTradeReferralQuotes[quote.id],quote)&&job.quoteHash===appTradeReferralQuoteHash(quote));
    if(!same(state.appTradeReferralScans[quote.id],saved))return;
    checkpoints.set(job,{state,store,job:structuredClone(job)});
    state.appTradeReferralScans[quote.id]=job;
   });
  }
 };
 return createAppTradeReferralBackfill({store,generation,connection,service,cluster:'devnet',enabled,privateScanner});
}
