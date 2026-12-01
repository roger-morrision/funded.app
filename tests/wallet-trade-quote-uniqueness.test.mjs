import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {walletTradeRows} from '../server/wallet-trades.mjs';
test('wrapped SOL balance metadata does not duplicate a PumpSwap buy event',()=>{
  const mint=Keypair.fromSeed(new Uint8Array(32).fill(81)).publicKey,wallet=Keypair.fromSeed(new Uint8Array(32).fill(82)).publicKey;
  const signature='1'.repeat(88),program=String(PUMP_AMM_PROGRAM_ID);
  const event={name:'buyEvent',data:{pool:canonicalPumpPoolPda(mint,NATIVE_MINT),user:wallet,
    userQuoteAmountIn:100000000n,baseAmountOut:500000n,poolBaseTokenReserves:1000000n,poolQuoteTokenReserves:1000000000n,virtualQuoteReserves:0n}};
  const balance=key=>({mint:String(key),uiTokenAmount:{decimals:9,amount:'1000000'}});
  const transaction={slot:1,blockTime:100,transaction:{signatures:[signature],message:{accountKeys:[wallet]}},
    meta:{err:null,preTokenBalances:[balance(mint),balance(NATIVE_MINT)],postTokenBalances:[balance(mint),balance(NATIVE_MINT)],
      logMessages:[`Program ${program} invoke [1]`,'Program data: AA==',`Program ${program} success`]}};
  const read=()=>walletTradeRows({transaction,reference:{signature,slot:1,confirmationStatus:'finalized'},wallet:String(wallet),decodePoolEvent:()=>event,anyQuote:true});
  assert.equal(read().length,1);
  // Distinct trade events in one transaction remain separate records.
  transaction.meta.logMessages.splice(2,0,'Program data: AA==');
  assert.equal(read().length,2);
});
