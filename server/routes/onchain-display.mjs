import {PublicKey} from '@solana/web3.js';
import {assertRpcNetwork,requireSolanaCluster} from '../../solana-network.js';
import {readCoinDisplaySnapshot} from '../../coin-display-snapshot.js';
import {SharedRpcConnection} from '../rpc-connection.mjs';
import {displayAccountsForCluster,withDisplayAccounts} from '../live/account-state.mjs';

export function createOnchainDisplayRoute({cluster,rpcUrl,getPrimaryRich=async()=>({}),respond,readSnapshot,now=Date.now}={}){
  requireSolanaCluster(cluster);
  const pending=new Map();let rpc,primaryPending,primaryValue,primaryAt=-Infinity;
  const readPrimary=async()=>{
    if(primaryValue&&now()-primaryAt<5000)return primaryValue;
    primaryPending||=Promise.resolve().then(getPrimaryRich).then(value=>{primaryAt=now();return primaryValue=value;}).finally(()=>{primaryPending=null;});
    return primaryPending;
  };
  const read=readSnapshot||(async mint=>{
    rpc||=new SharedRpcConnection(rpcUrl,'finalized');
    await assertRpcNetwork(rpc,cluster);
    const state=displayAccountsForCluster(cluster),connection=withDisplayAccounts(rpc,state);
    const primary=await readPrimary();
    const result=await readCoinDisplaySnapshot({connection,mint,cluster,...(mint===primary.fundedMint&&primary.pool?{poolAddress:primary.pool}:{})});
    state.rememberMarket(mint,result);
    return {...result,freshness:connection.displayFreshness};
  });
  return async(req,res,url)=>{
    const match=req.method==='GET'&&/^\/api\/tokens\/([^/]+)\/onchain$/.exec(url.pathname);
    if(!match)return false;
    let mint;
    try{mint=new PublicKey(decodeURIComponent(match[1])).toBase58();}
    catch{respond(res,400,{error:'A valid Solana mint is required.'});return true;}
    try{
      let work=pending.get(mint);
      if(!work){
        if(pending.size>=32){respond(res,503,{error:'On-chain display reads are busy.',refreshing:true});return true;}
        work=read(mint).finally(()=>pending.delete(mint));pending.set(mint,work);
      }
      const snapshot=await work;
      const freshness=snapshot.freshness||{cluster,sourceSlot:snapshot.slot,commitment:'finalized',observedAt:now(),indexedAt:now()};
      respond(res,200,{...snapshot,mint,cluster,source:'finalized-account-batch',freshness});
    }catch{respond(res,503,{error:'On-chain display state is temporarily unavailable.',refreshing:true});}
    return true;
  };
}
