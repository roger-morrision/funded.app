import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {createHolderHistoryIndexer} from '../../server/holder-history-indexer.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)),mint=key(1),holders=[key(2),key(3)],addresses=[key(4),key(5)];
const genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
function fixture({partial=false,error='Too many accounts requested (Large number of pubkeys), Please use getProgramAccountsV2 with pagination'}={}){
 const mintData=Buffer.alloc(82);mintData.writeBigUInt64LE(100n,36);const infos=addresses.map((address,i)=>{const data=Buffer.alloc(165);mint.toBuffer().copy(data,0);holders[i].toBuffer().copy(data,32);data.writeBigUInt64LE(i?20n:80n,64);data[108]=1;return{owner:TOKEN_PROGRAM_ID,data};});
 const state={holderSnapshots:{}},calls={indexed:0,writes:0};const store={transaction:async fn=>{calls.writes++;return fn(state);}};
 const connection={getGenesisHash:async()=>genesis,getAccountInfo:async()=>({owner:TOKEN_PROGRAM_ID,data:mintData}),getSlot:async()=>100,getBlockTime:async()=>1000,getProgramAccounts:async()=>{throw Error(error);},getMultipleAccountsInfo:async batch=>batch.map(address=>infos[addresses.findIndex(a=>a.equals(address))]),getTokenLargestAccounts:async()=>({value:[{address:addresses[0]}]})};
 const fetchImpl=async()=>{calls.indexed++;return{ok:true,json:async()=>({result:{token_accounts:addresses.slice(0,partial?1:2).map(address=>({address:String(address),amount:999999999}))}})};};
 const indexer=createHolderHistoryIndexer({connection,store,rpcUrl:'https://example.invalid',fetchImpl,expectedGenesisHash:genesis});return{indexer,state,calls};
}
test('provider scan-limit fallback verifies indexed addresses against full on-chain mint supply',async()=>{
 const f=fixture(),snapshot=await f.indexer.capture(mint,1000000);assert.equal(snapshot.source,'indexed-token-accounts-complete');assert.equal(snapshot.tokenAccountCount,2);assert.equal(snapshot.finalized,true);assert.equal(snapshot.accounts.reduce((n,r)=>n+BigInt(r.balance),0n),100n);assert.equal(snapshot.accounts.find(r=>r.wallet===String(holders[0])).balance,'80');assert.equal(f.calls.writes,1);
});
test('scan-limit fallback cannot publish partial indexed or largest-account coverage',async()=>{
 const f=fixture({partial:true});await assert.rejects(f.indexer.capture(mint,1000000),/coverage is 80 of 100/);assert.equal(f.calls.indexed,1);assert.equal(f.calls.writes,0);assert.deepEqual(f.state.holderSnapshots,{});
});
test('quota and unrelated holder-scan errors remain failures without fallback or synthetic history',async()=>{
 for(const error of ['429 Too Many Requests','Account owner mismatch']){const f=fixture({error});await assert.rejects(f.indexer.capture(mint,1000000),new RegExp(error));assert.equal(f.calls.indexed,0);assert.equal(f.calls.writes,0);}
});
