import {activeBoostMultiplier, currentBoostSnapshot, boostPackage} from '../../../boost-offer.js';

// A successful write is newer than the shared read caches. Retain its full
// server-computed total briefly; never add it to an aggregate and double count.
export function createConfirmedBoosts({now=Date.now,maxAgeMs=120_000}={}) {
  const recent=new Map();
  function remember(receipt,cluster) {
    // The server stamps startsAt with its own clock; a browser clock a little behind it
    // would otherwise see the just-confirmed boost as "not started yet". Clamp starts to
    // local now (bounded skew) so the server-confirmed total is kept.
    const local=now(),skew=5*60_000;
    const raw=receipt?.active&&Array.isArray(receipt.active.packages)
      ? {...receipt.active,packages:receipt.active.packages.map(row=>{
        const start=Date.parse(row?.startsAt);
        return Number.isFinite(start)&&start>local&&start-local<=skew?{...row,startsAt:new Date(local).toISOString()}:row;
      })}
      : receipt?.active;
    const active=currentBoostSnapshot({[receipt?.mint]:raw},local)[receipt?.mint];
    if(receipt?.cluster!==cluster || receipt?.status!=='finalized' || receipt?.adminBoost!==true
      || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(receipt?.mint||'')
      || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(receipt?.signature||'')
      || boostPackage(receipt?.packageId)?.multiplier!==receipt?.multiplier
      || !active || active.mint!==receipt.mint || active.multiplier<receipt.multiplier)
      throw new Error('The confirmed boost total could not be verified.');
    recent.set(`${cluster}:${receipt.mint}`,{cluster,active:structuredClone(active),until:now()+maxAgeMs});
  }
  // A paid boost: the per-mint read (/api/boosts?mint=) is uncached, while the shared
  // list is a live snapshot up to 30 s old. Keep the fresh server total for that mint.
  function rememberActive(mint,serverActive,cluster) {
    const local=now(),skew=5*60_000;
    if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint||'')||serverActive?.mint!==mint||!Array.isArray(serverActive.packages))return false;
    const raw={...serverActive,packages:serverActive.packages.map(row=>{
      const start=Date.parse(row?.startsAt);
      return Number.isFinite(start)&&start>local&&start-local<=skew?{...row,startsAt:new Date(local).toISOString()}:row;
    })};
    const active=currentBoostSnapshot({[mint]:raw},local)[mint];
    if(!active)return false;
    recent.set(`${cluster}:${mint}`,{cluster,active:structuredClone(active),until:local+maxAgeMs});
    return true;
  }
  function merge(records,cluster) {
    const merged=currentBoostSnapshot(records,now());
    for(const [key,row] of recent) {
      if(row.until<=now()){recent.delete(key);continue;}
      if(row.cluster!==cluster)continue;
      const confirmed=currentBoostSnapshot({[row.active.mint]:row.active},now())[row.active.mint];
      if(confirmed && activeBoostMultiplier(merged[confirmed.mint],now())<=confirmed.multiplier)
        merged[confirmed.mint]=confirmed;
    }
    return merged;
  }
  return {remember,rememberActive,merge};
}
export const confirmedBoosts=createConfirmedBoosts();
