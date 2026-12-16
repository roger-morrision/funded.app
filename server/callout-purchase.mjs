import bs58 from 'bs58';
import {PublicKey} from '@solana/web3.js';
import {getPumpAmmProgram} from '@pump-fun/pump-swap-sdk';
import {walletTradeRows} from './wallet-trades.mjs';
import {completeFinalizedEventReceipt} from './finalized-event-receipt.mjs';

// Standard launch supply: 1,000,000,000 tokens at 6 decimals.
export const LAUNCH_SUPPLY_RAW=1_000_000_000_000_000n;

// The receipt's reserve ratio proves the historical price (lamports per raw
// token), not the historical supply. With no mint authority, supply can only
// fall (burns); if it still equals the launch supply it never changed, so the
// current supply is the supply at the buy. Otherwise entry MC stays unknown.
export function entryCapFromMint(data,price) {
 const bytes=Buffer.from(data||[]);
 if(!(Number.isFinite(price)&&price>0)||bytes.length<82||bytes.readUInt32LE(0)!==0||bytes[45]!==1)return null;
 if(bytes.readBigUInt64LE(36)!==LAUNCH_SUPPLY_RAW)return null;
 const cap=price*Number(LAUNCH_SUPPLY_RAW)/1e9;
 return Number.isFinite(cap)&&cap>0?cap:null;
}

async function provenEntryCapSol({connection,price,mint}) {
 if(!(Number.isFinite(price)&&price>0))return null;
 const account=await connection.getAccountInfo(new PublicKey(mint),'finalized').catch(()=>null);
 return entryCapFromMint(account?.data,price);
}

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
   const marketCapSol=await provenEntryCapSol({connection,price:buys.at(-1).priceRatio,mint});
   return {signature,solLamports,marketCapSol,slot:transaction.slot,blockTime:transaction.blockTime};
  }catch{return null;}
 };
}
