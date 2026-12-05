import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {BONUS_USD_FEEDS,DEVNET_PYTH_SOURCE,bonusUsdMicros} from '../server/daily-bonus-helius-price.mjs';
import {createDevnetBonusPriceReader} from '../server/daily-bonus-devnet-price.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

const PUSH='pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT',RECEIVER='rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
function update({price=15000000000n,publish}){
  const data=Buffer.alloc(101);createHash('sha256').update('global:update_price_feed').digest().subarray(0,8).copy(data,0);
  data.writeUInt32LE(85,8);data[12]=0;Buffer.from(BONUS_USD_FEEDS.SOL.id,'hex').copy(data,13);
  data.writeBigInt64BE(price,45);data.writeBigUInt64BE(1000n,53);data.writeInt32BE(-8,61);
  data.writeBigInt64BE(BigInt(publish),65);data.writeBigInt64BE(BigInt(publish-1),73);return bs58.encode(data);
}
const tx=(sig,publish)=>({transaction:{signatures:[sig],message:{accountKeys:['payer',RECEIVER,PUSH,'x','y',BONUS_USD_FEEDS.SOL.account],
  instructions:[{programIdIndex:2,accounts:[0,1,0,0,0,5],data:update({publish})}]}},meta:{err:null}});
const connection=(blocks,genesis=SOLANA_GENESIS.devnet)=>({getGenesisHash:async()=>genesis,getSlot:async()=>1000,
  getBlockTime:async slot=>1_000_000+slot*0.4|0,
  getBlock:async slot=>blocks[slot]??null});

test('reads the newest finalized Devnet Pyth update before the trade',async()=>{
  const time=1_000_000+400*0.4|0;
  const blocks={598:{blockTime:1_000_000+598*0.4|0,transactions:[tx('A'.repeat(88),1_000_000+239)]},
    597:{blockTime:1_000_000+597*0.4|0,transactions:[]}};
  const read=createDevnetBonusPriceReader({connection:connection(blocks)});
  const evidence=await read({asset:'SOL',beforeTime:1_000_240});
  assert.equal(evidence.source,DEVNET_PYTH_SOURCE);assert.equal(evidence.price,'15000000000');
  assert.equal(time,1_000_160);
  const micros=bonusUsdMicros({asset:'SOL',amountRaw:'1000000000',decimals:9,tradeTime:1_000_240,priceEvidence:evidence,cluster:'devnet'});
  assert.equal(micros,'150000000');
  assert.throws(()=>bonusUsdMicros({asset:'SOL',amountRaw:'1000000000',decimals:9,tradeTime:1_000_240,priceEvidence:evidence,cluster:'mainnet-beta'}));
  assert.throws(()=>bonusUsdMicros({asset:'SOL',amountRaw:'1000000000',decimals:9,tradeTime:1_000_240,priceEvidence:evidence}));
});
test('rejects a non-Devnet RPC and missing updates',async()=>{
  await assert.rejects(createDevnetBonusPriceReader({connection:connection({},SOLANA_GENESIS['mainnet-beta'])})({asset:'SOL',beforeTime:1_000_240}));
  await assert.rejects(createDevnetBonusPriceReader({connection:connection({}),maxBlocks:5})({asset:'SOL',beforeTime:1_000_240}),/No finalized Devnet Pyth/);
});
