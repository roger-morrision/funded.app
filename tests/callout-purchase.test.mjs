import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';

test('purchase reader keeps transaction amounts and reserve MC separate from current wallet holdings',async()=>{
 const {createCalloutPurchaseReader}=await import('../server/callout-purchase.mjs');
 const author=Keypair.generate().publicKey.toBase58(),mint=Keypair.generate().publicKey.toBase58(),signature=bs58.encode(new Uint8Array(64).fill(3));
 const transaction={slot:123,blockTime:Math.floor(Date.now()/1000),meta:{err:null},transaction:{signatures:[signature],message:{accountKeys:[author],header:{numRequiredSignatures:1}}}};
 const mintData=Buffer.alloc(82);mintData.writeBigUInt64LE(1000000000000000n,36);mintData[44]=6;
 let supplyReads=0;
 const connection={getTransaction:async(_,config)=>{assert.equal(config.commitment,'finalized');return transaction;},getMultipleAccountsInfo:async()=>{supplyReads++;return [{data:mintData}];}};
 const trade={mint,trader:author,signature,side:'buy',solLamports:'123456789',tokenAmountRaw:'1000000',decimals:6,priceRatio:0.000002,finalized:true};
 const read=createCalloutPurchaseReader({getConnection:()=>connection,decodeTrades:()=>[trade]});
 const value=await read({signature,author,mint});assert.equal(value.solLamports,'123456789');assert.equal(value.marketCapSol,null);
 // A later burn changes the current account without changing the original buy.
 mintData.writeBigUInt64LE(500000000000000n,36);
 assert.deepEqual(await read({signature,author,mint}),value);
 assert.equal(supplyReads,0);
 trade.trader=Keypair.generate().publicKey.toBase58();assert.equal(await read({signature,author,mint}),null);
 trade.trader=author;trade.side='sell';assert.equal(await read({signature,author,mint}),null);
 trade.side='buy';transaction.meta.err={InstructionError:[1,'failed']};assert.equal(await read({signature,author,mint}),null);
 transaction.meta.err=null;transaction.transaction.message.header.numRequiredSignatures=0;assert.equal(await read({signature,author,mint}),null);
});
