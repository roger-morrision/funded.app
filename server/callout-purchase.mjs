import bs58 from 'bs58';
import {PublicKey} from '@solana/web3.js';
import {getPumpAmmProgram} from '@pump-fun/pump-swap-sdk';
import {walletTradeRows} from './wallet-trades.mjs';
import {readMint} from './callout-market.mjs';
import {completeFinalizedEventReceipt} from './finalized-event-receipt.mjs';

// Read one finalized receipt, never the wallet's aggregate purchase history.
export function createCalloutPurchaseReader({getConnection,cluster='devnet',decodeTrades=walletTradeRows}) {
 return async ({signature,author,mint})=>{
  try {
   if(bs58.decode(signature).length!==64)return null;
   const connection=getConnection();
   let transaction=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
   if(!transaction||transaction.meta?.err!==null||transaction.transaction?.signatures?.[0]!==signature
    ||!Number.isSafeInteger(transaction.slot)||!Number.isSafeInteger(transaction.blockTime))return null;
   const message=transaction.transaction.message,keys=message.staticAccountKeys||message.accountKeys||[];
   const signer=keys.slice(0,message.header?.numRequiredSignatures||0).some(key=>(key.toBase58?.()||String(key))===author);
   if(!signer)return null;
   const coder=getPumpAmmProgram(connection).coder.events;
   const decode=()=>decodeTrades({transaction,reference:{signature,slot:transaction.slot,confirmationStatus:'finalized'},
    wallet:author,decodePoolEvent:coder.decode.bind(coder),includePriceRatio:true});
   let rows;
   try{rows=decode();}catch(error){
    if(!['logs-incomplete','logs-unavailable'].includes(error.reason))throw error;
    transaction=await completeFinalizedEventReceipt({connection,transaction,signature,cluster});rows=decode();
   }
   const buys=rows.filter(row=>row.mint===mint&&row.trader===author&&row.signature===signature&&row.side==='buy'&&row.finalized===true);
   if(!buys.length||rows.some(row=>row.mint===mint&&row.side==='sell')
    ||buys.some(row=>!/^\d+$/.test(row.solLamports)||BigInt(row.solLamports)<=0n))return null;
   const solLamports=buys.reduce((sum,row)=>sum+BigInt(row.solLamports),0n).toString();
   let marketCapSol=null;
   // Receipt reserve ratios use lamports per raw token; mint raw supply cancels decimals.
   // An unsupported route keeps entry MC unavailable rather than borrowing today's MC.
   const price=buys.at(-1).priceRatio;
   if(Number.isFinite(price)&&price>0){
    const accounts=await connection.getMultipleAccountsInfo([new PublicKey(mint)],{commitment:'finalized',minContextSlot:transaction.slot});
    const supply=readMint(accounts[0]?.data)?.supply;
    const cap=supply?price*Number(supply)/1e9:null;
    if(Number.isFinite(cap)&&cap>0)marketCapSol=cap;
   }
   return {signature,solLamports,marketCapSol,slot:transaction.slot,blockTime:transaction.blockTime};
  }catch{return null;}
 };
}
