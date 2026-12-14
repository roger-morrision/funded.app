// Network-none engineering ONLY: preload before fixed provider readers capture
// fetch/time. Never selected by application code or an environment grant.
import assert from 'node:assert/strict';
assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
globalThis.__custodyAgencyMarket={coingecko:100,kraken:'100.0',requests:[]};
Date.now=()=>1800000000000;
globalThis.fetch=async url=>{
 const fixture=globalThis.__custodyAgencyMarket;fixture.requests.push(String(url));
 if(String(url)==='https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd')return{ok:true,json:async()=>({solana:{usd:fixture.coingecko}})};
 if(String(url)==='https://api.kraken.com/0/public/Ticker?pair=SOLUSD')return{ok:true,json:async()=>({error:[],result:{SOLUSD:{c:[fixture.kraken]}}})};
 assert.fail('No other external request is permitted in the synthetic agency fixture.');
};
