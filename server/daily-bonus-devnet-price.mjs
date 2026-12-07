import {BONUS_USD_FEEDS,DEVNET_PYTH_SOURCE,decodeFinalizedPythUpdate} from './daily-bonus-helius-price.mjs';
import {assertRpcNetwork} from '../solana-network.js';

// QA-only historical price reader for Devnet. The same Pyth push feed accounts
// are updated on Devnet every few seconds, so the newest finalized update in the
// blocks right before a trade is the price evidence. No Mainnet provider is used,
// and bonusUsdMicros accepts this source only when the caller's cluster is Devnet.
const SLOT_SECONDS=0.4;
export function createDevnetBonusPriceReader({connection,maxAgeSeconds=120,maxBlocks=90}={}){
  if(!connection?.getBlock||!connection.getBlockTime||!connection.getSlot)throw new Error('A Devnet connection is required.');
  let checked=false,anchor=null;
  const blockTime=async slot=>{try{return await connection.getBlockTime(slot);}catch{return null;}};
  async function slotAtOrBefore(time,signal){
    if(!anchor){const slot=await connection.getSlot('finalized');const at=await blockTime(slot);
      if(!Number.isSafeInteger(at))throw new Error('Devnet slot time is unavailable.');anchor={slot,at};}
    let slot=anchor.slot-Math.max(0,Math.round((anchor.at-time)/SLOT_SECONDS));
    for(let step=0;step<12;step++){
      signal?.throwIfAborted();
      const at=await blockTime(slot);
      if(!Number.isSafeInteger(at)){slot-=1;continue;}
      const delta=time-at;
      if(delta>=0&&delta<=3){
        // Advance to the newest slot that is still at or before the requested time.
        for(let ahead=0;ahead<12;ahead++){
          let next=await blockTime(slot+1);if(next==null)next=await blockTime(slot+2)==null?null:await blockTime(slot+2);
          if(next==null||next>time)break;slot+=1;
        }
        return slot;
      }
      slot+=Math.trunc(delta/SLOT_SECONDS)||(delta>0?1:-1);
    }
    throw new Error('Could not locate the Devnet slot for the trade time.');
  }
  return async function read({asset,beforeTime,signal}){
    signal?.throwIfAborted();
    const feed=BONUS_USD_FEEDS[asset];
    if(!feed||!Number.isSafeInteger(beforeTime)||beforeTime<=maxAgeSeconds)throw new Error('Unsupported bonus price asset or timestamp.');
    if(!checked){await assertRpcNetwork(connection,'devnet');checked=true;}
    const start=await slotAtOrBefore(beforeTime-1,signal);
    for(let slot=start;slot>start-maxBlocks;slot--){
      signal?.throwIfAborted();
      let block;
      try{block=await connection.getBlock(slot,{commitment:'finalized',maxSupportedTransactionVersion:1,
        transactionDetails:'full',rewards:false,encoding:'json'});}catch{continue;}
      if(!block||!Number.isSafeInteger(block.blockTime)||block.blockTime>=beforeTime)continue;
      let found=null;
      for(const item of block.transactions||[]){
        const signature=item.transaction?.signatures?.[0];
        const evidence=signature&&decodeFinalizedPythUpdate({slot,blockTime:block.blockTime,meta:item.meta,transaction:item.transaction},
          {signature,...feed,beforeTime,maxAgeSeconds,source:DEVNET_PYTH_SOURCE});
        if(evidence)found=evidence;
      }
      if(found)return found;
    }
    throw new Error(`No finalized Devnet Pyth ${asset}/USD update within ${maxAgeSeconds} seconds before the trade.`);
  };
}
