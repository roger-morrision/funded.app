import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,MintLayout} from '@solana/spl-token';
import {estimateTradeAccountCosts} from '../src/features/experience/trade-costs.js';
import {hasBuyQuoteBalance} from '../trade-spend-guard.js';
const key=()=>Keypair.generate().publicKey;
test('paired first buy counts each missing ATA once using actual RPC rent and exact message fee',async()=>{
 const user=key(),mint=key(),addresses=[key(),key(),key()];let queried;
 const instructions=addresses.map(address=>createAssociatedTokenAccountIdempotentInstruction(user,address,key(),mint));
 instructions.push(instructions[0]);
 const trade={user,instructions};
 const rpc={getMultipleAccountsInfo:async keys=>{queried=keys;return keys.map(()=>null);},getMinimumBalanceForRentExemption:async size=>{assert.equal(size,165);return 2039280;},
   getLatestBlockhash:async()=>({blockhash:key().toBase58()}),getFeeForMessage:async()=>({value:5000})};
 trade.networkCostsLamports=await estimateTradeAccountCosts(rpc,trade);
 assert.equal(queried.length,3);assert.equal(trade.networkCostsLamports,'6122840');
 const inputs={amount:1,quoteDecimals:6,slippagePercent:1,feeBps:100,trade};
 assert.equal(hasBuyQuoteBalance({quoteRaw:2000000,solLamports:5500000},inputs),false);
 assert.equal(hasBuyQuoteBalance({quoteRaw:2000000,solLamports:6122840},inputs),true);
});
test('existing ATAs incur no rent and missing RPC evidence rejects before signing',async()=>{
 const user=key(),mint=key(),instructions=[createAssociatedTokenAccountIdempotentInstruction(user,key(),key(),mint)];
 const rpc={getMultipleAccountsInfo:async()=>[{owner:TOKEN_PROGRAM_ID}],getMinimumBalanceForRentExemption:async()=>{throw Error('no missing account');},
   getLatestBlockhash:async()=>({blockhash:key().toBase58()}),getFeeForMessage:async()=>({value:7000})};
 assert.equal(await estimateTradeAccountCosts(rpc,{user,instructions}),'7000');
 await assert.rejects(estimateTradeAccountCosts({...rpc,getFeeForMessage:async()=>({value:null})},{user,instructions}));
});
test('Token-2022 ATA rent includes immutable-owner account space from the mint program',async()=>{
 const user=key(),mint=key(),ata=key(),data=Buffer.alloc(MintLayout.span);
 MintLayout.encode({mintAuthorityOption:0,mintAuthority:SystemProgram.programId,supply:100n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:SystemProgram.programId},data);
 const trade={user,instructions:[createAssociatedTokenAccountIdempotentInstruction(user,ata,user,mint,TOKEN_2022_PROGRAM_ID)]};
 const rpc={getMultipleAccountsInfo:async keys=>keys[0].equals(ata)?[null]:[{owner:TOKEN_2022_PROGRAM_ID,data}],
   getMinimumBalanceForRentExemption:async size=>{assert.equal(size,170);return 2074080;},getLatestBlockhash:async()=>({blockhash:key().toBase58()}),getFeeForMessage:async()=>({value:5000})};
 assert.equal(await estimateTradeAccountCosts(rpc,trade),'2079080');
});
