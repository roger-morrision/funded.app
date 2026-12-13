import { createHash } from 'node:crypto';
import { selectReceiptCandidates,FINALIZED_COLLECTION_LIMIT } from './receipt-candidates.mjs';
import { verifyCollectionReceipt, verifyPayoutReceipt } from './receipt-evidence.mjs';
import { createReadCache } from './read-cache.mjs';
import { receiptFingerprint, cachedReceiptProof } from './receipt-history.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

function evidenceResult(base,candidates,unavailableRecords){
  const checked=candidates.collections.length+candidates.payouts.length;
  const verified=base.verifiedCollections.length+base.verifiedPayouts.length;
  const incomplete=unavailableRecords>0||checked<candidates.coverage.recordedCollections+candidates.coverage.recordedPayouts||verified<checked;
  return{...base,status:verified?incomplete?'partial':'onchain-indexed':unavailableRecords?'unavailable':'unverified-records',
    reason:incomplete?`Only matching ${base.commitment} transaction deltas are displayed; totals may be incomplete.`:`All checked receipts have ${base.commitment} matching balance deltas.`,unavailableRecords};
}

export function createReceiptEvidenceReader({ store, cluster, connectionFactory, officialGenesis, maxActive = 4, commitment = 'confirmed',now=Date.now }) {
  if (!['confirmed','finalized'].includes(commitment)) throw new Error('Unsupported receipt commitment.');
  if (!['devnet','mainnet-beta'].includes(cluster)) throw new Error('Unsupported receipt cluster.');
  const globalCache = createReadCache({ ttlMs: 30_000, maxEntries: 1 });
  const scopedCache = createReadCache({ ttlMs: 30_000, maxEntries: 100 });
  let active = 0;
  async function verify(candidates,{indexedOnly=false}={}) {
    const { collections, payouts, coverage, scope } = candidates;
    const base = { cluster, generatedAt: new Date().toISOString(), verifiedCollections: [], verifiedPayouts: [], coverage, scope, commitment, indexedRecords:0 };
    const unavailable = reason => ({ ...base, status: 'unavailable', reason });
    if (!coverage.recordedCollections && !coverage.recordedPayouts) return { ...base, status: 'no-records', reason: 'No collection or payout signatures are recorded.' };
    // Separate creator windows must not create unbounded aggregate RPC fan-out.
    // Fail closed instead of growing an unbounded queue behind slow RPC requests.
    if (active >= maxActive) return unavailable('Receipt verification is busy. Try again shortly; do not submit another payout.');
    active += 1;
    try {
      let unavailableRecords = 0;
      const work = [
        ...collections.map(record => ({ kind:'collections', record, check: verifyCollectionReceipt, target: base.verifiedCollections })),
        ...payouts.map(record => ({ kind:'payouts', record, check: verifyPayoutReceipt, target: base.verifiedPayouts })),
      ];
      const pending=[];
      let indexed=new Map();
      if(commitment==='finalized') {
        try {
          for(let offset=0;offset<work.length;offset+=24){
            const entries=await store.readReceiptProofs(work.slice(offset,offset+24).map(item=>receiptFingerprint(item.kind,item.record)));
            for(const entry of entries)indexed.set(entry.key,entry);
          }
        }
        catch { base.indexStorage='unavailable'; }
      }
      for(const item of work) {
        const key=receiptFingerprint(item.kind,item.record),entry=indexed.get(key);
        const proof=cachedReceiptProof(entry,item.kind,item.record);
        if(proof){item.target.push({...proof,verifiedAt:entry.verifiedAt});base.indexedRecords++;}
        else pending.push({...item,key});
      }
      if(indexedOnly)return evidenceResult(base,candidates,pending.length);
      let connection;
      if(pending.length) {
        connection = connectionFactory();
        try {
          const [configured, official] = await Promise.all([
            trackProcessOperation('receipt-configured-genesis',()=>connection.getGenesisHash()),
            trackProcessOperation('receipt-official-genesis',officialGenesis),
          ]);
          if (!configured || configured !== official) return unavailable('Configured RPC does not match the selected Solana cluster.');
        } catch { return unavailable('Selected Solana cluster genesis could not be verified.'); }
      }
      const additions=[];
      for (let index = 0; index < pending.length; index += 4) {
        await Promise.all(pending.slice(index, index + 4).map(async ({ record, check, target, key }) => {
          try {
            const transaction = await connection.getTransaction(record.signature, { commitment, maxSupportedTransactionVersion: 1 });
            if (!transaction) { unavailableRecords += 1; return; }
            const proof = check(record, transaction);
            if (proof) {
              target.push(proof);
              if(commitment==='finalized')additions.push({key,cluster,commitment,proof,verifiedAt:new Date().toISOString()});
            }
          } catch { unavailableRecords += 1; }
        }));
      }
      if(additions.length) {
        try {
          const entries=[...new Map(additions.map(entry=>[entry.key,entry])).values()];
          for(let offset=0;offset<entries.length;offset+=24)await store.writeReceiptProofs(entries.slice(offset,offset+24));
          base.indexStorage='persistent';
        }
        catch { base.indexStorage='unavailable'; }
      }
      return evidenceResult(base,candidates,unavailableRecords);
    } finally { active -= 1; }
  }
  // A cold global index must not hold Analytics behind the full RPC backfill.
  // Seed a separate immutable snapshot from durable proofs, then let one scan
  // replace it on completion. Scoped operator/backfill readers still await RPC.
  let latestGlobal,latestKey,seedLoad,background,nextRefresh=0;
  const verifiedCount=value=>value.verifiedCollections.length+value.verifiedPayouts.length;
  async function finalizedGlobal(){
    if(latestGlobal&&now()<nextRefresh)return latestGlobal;
    if(seedLoad)return seedLoad;
    seedLoad=(async()=>{
      const candidates=await store.readReceiptCandidates(cluster,{collectionLimit:FINALIZED_COLLECTION_LIMIT});
      const key=createHash('sha256').update(JSON.stringify(candidates)).digest('hex');
      const seed=await verify(candidates,{indexedOnly:true});
      if(latestKey!==key||!latestGlobal||verifiedCount(seed)>=verifiedCount(latestGlobal))latestGlobal=seed;
      latestKey=key;nextRefresh=now()+30000;
      if(!background&&verifiedCount(latestGlobal)<candidates.collections.length+candidates.payouts.length){
        background=trackProcessOperation('finalized-receipt-rebuild',()=>verify(candidates)).then(value=>{
          if(latestKey===key&&verifiedCount(value)>=verifiedCount(latestGlobal)){latestGlobal=value;nextRefresh=now()+30000;}
        })
          .catch(()=>{}).finally(()=>{background=null;});
      }
      return latestGlobal;
    })().finally(()=>{seedLoad=null;});
    return seedLoad;
  }
  return async (scopedState = null) => {
    if (!scopedState) return commitment==='finalized'?finalizedGlobal():globalCache('global', async () => verify(await store.readReceiptCandidates(cluster)));
    const candidates = selectReceiptCandidates(scopedState, cluster, { creatorScoped: true });
    // Financial record edits invalidate cached evidence, even within the 30-second TTL.
    const fingerprint = createHash('sha256').update(JSON.stringify(candidates)).digest('hex');
    return scopedCache(fingerprint, () => verify(candidates));
  };
}
