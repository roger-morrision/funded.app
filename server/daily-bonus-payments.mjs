import { rewardPayoutGroups } from './reward-batch.mjs';
import { nativeRecipientFundingPending } from './native-reward-recipient.mjs';
import {dailyBonusBitmapStore} from './daily-bonus-bitmap-store.mjs';

export async function payDailyBonusLeaves({ chain, plan, readLedger, rewardStore, day, source, snapshot, cluster, now }) {
  const bitmap=plan.receiptMode==='bitmap';
  if(bitmap)plan={...plan,id:`daily-bonus:${day}:${source.collectionSignature}`,asset:plan.manifest.asset,kind:'bonus'};
  const store=bitmap?dailyBonusBitmapStore({rewardStore,day,source,snapshot,plan,cluster}):undefined;
  const saved = bitmap?((await store.readSchedule(plan.id)).payments??{})
    :(await readLedger()).dailyBonusSnapshots[day].payouts[source.collectionSignature].payments;
  const leaves = plan.manifest.leaves.filter(leaf => !saved[leaf.recipient]?.finalized || !saved[leaf.recipient]?.balanceDeltaVerified);
  for await (const group of rewardPayoutGroups({ chain, plan, leaves,store })) {
    const current = (await readLedger()).dailyBonusSnapshots[day];
    if (current.status !== 'snapshotted' || current.snapshot.hash !== snapshot.hash)
      throw new Error('Daily bonus snapshot changed or was paused before payment.');
    let failure;
    for (const { leaf, result:payment, error } of await group.submit()) {
      if (error) {
        const pending = nativeRecipientFundingPending(error);
        if (!pending) { failure ||= error; continue; }
        await rewardStore.transaction(state => {
          const payments = state.dailyBonusSnapshots[day].payouts[source.collectionSignature].payments;
          if (!payments[leaf.recipient]?.finalized) payments[leaf.recipient] = {
            ...pending, amount:leaf.amount, checkedAt:new Date(now() * 1000).toISOString() };
        });
      } else if (!payment?.finalized || !payment.balanceDeltaVerified) {
        failure ||= new Error('Daily bonus payment lacks finalized account and balance evidence.');
      } else await rewardStore.transaction(state => {
        if(payment.payoutTransactionVerified){
          const row=state.dailyBonusSnapshots[day].payouts[source.collectionSignature];
          if(row.payoutAttempts?.[leaf.recipient]?.state!=='verified'||row.payments?.[leaf.recipient]?.signature!==payment.signature)
            throw new Error('Daily bonus bitmap payment lacks its durable batch proof.');
          return;
        }
        state.dailyBonusSnapshots[day].payouts[source.collectionSignature].payments[leaf.recipient] = {
          ...payment, cluster, amount:leaf.amount, paidAt:new Date(now() * 1000).toISOString() };
      });
    }
    if (failure) throw failure;
  }
}
