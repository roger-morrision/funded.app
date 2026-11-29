import {Connection,PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {publishLiveTrade} from './invalidation.mjs';

// Provider notifications invalidate display snapshots only. Periodic hub scans
// repair missed notifications; payment/eligibility readers still verify chain state.
export async function startLiveAccountFeed({rpcUrl,wsUrl,accounts,cluster,
  connectionFactory=(url,options)=>new Connection(url,options),notify=publishLiveTrade}={}){
  const endpoint=new URL(wsUrl);
  if(!['ws:','wss:'].includes(endpoint.protocol)||!SOLANA_GENESIS[cluster])throw Error('Invalid account feed configuration.');
  if(!Array.isArray(accounts)||accounts.length>64)throw Error('Account feed requires at most 64 explicit accounts.');
  const rows=accounts.map(row=>({address:new PublicKey(row.address),mint:new PublicKey(row.mint).toBase58()}));
  if(new Set(rows.map(row=>row.address.toBase58())).size!==rows.length)throw Error('Duplicate account feed address.');
  const connection=connectionFactory(rpcUrl,{commitment:'finalized',wsEndpoint:wsUrl});
  if(await connection.getGenesisHash()!==SOLANA_GENESIS[cluster])throw Error('Account feed RPC network mismatch.');
  const subscriptions=[];let stopped=false,notifications=0,lastNotificationAt=null;
  try{
    for(const row of rows)subscriptions.push(connection.onAccountChange(row.address,(_account,context)=>{
      if(stopped||!Number.isSafeInteger(context?.slot))return;
      notifications++;lastNotificationAt=new Date().toISOString();notify(row.mint);
    },'finalized'));
  }catch(error){await Promise.allSettled(subscriptions.map(id=>connection.removeAccountChangeListener(id)));throw error;}
  return {stats:()=>({subscriptions:subscriptions.length,notifications,lastNotificationAt}),
    async stop(){stopped=true;await Promise.allSettled(subscriptions.map(id=>connection.removeAccountChangeListener(id)));}};
}
