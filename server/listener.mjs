import {startLiveAccountFeed} from './live/account-feed.mjs';
import {createServer} from 'node:http';
import {installRpcWebsocketProxy} from './rpc-websocket-proxy.mjs';
import {installRewardShutdown} from './reward-shutdown.mjs';
import {deploymentCluster} from './network-write-policy.mjs';
import {installLiveData} from './live/install.mjs';
import {discoverLiveAccounts} from './live/discovery.mjs';
import {displayAccountsForCluster} from './live/account-state.mjs';
import {liveAccountProvider} from './live/provider-config.mjs';

export const PROXY_KEEP_ALIVE_MS=125_000;

export function startAppListener({port,host,handle,solanaRpcUrl,store,getPrimaryRich,onClose=()=>{},env=process.env}){
 const server=createServer();
 let accountFeed,closed=false,demandTimer,retryTimer,starting=false,attempt=0;
 const cluster=deploymentCluster(env);
 const accountState=displayAccountsForCluster(cluster);
 const onDemand=()=>{if(!demandTimer)demandTimer=setTimeout(()=>{demandTimer=null;void accountFeed?.reconcile();},250);};
 const stopMarketDiscovery=accountState.onMarket(onDemand);
 const liveHandle=installLiveData({server,handle,env,onDemand,getFeedStats:()=>({...accountFeed?.stats(),enabled:Boolean(accountFeed),cache:accountState.stats()})});
 // Explicit provider WebSocket configuration is optional; the shared gateway's
 // signature-only WebSocket cannot provide account subscriptions.
 async function startFeed(){
   if(closed||starting||env.FUNDED_LIVE_DATA==='false'||!solanaRpcUrl)return;
   starting=true;
   try{
     const provider=await liveAccountProvider({env,rpcUrl:solanaRpcUrl});
     const feed=await startLiveAccountFeed({rpcUrl:solanaRpcUrl,...provider,cluster,
       accounts:JSON.parse(env.FUNDED_LIVE_ACCOUNT_SUBSCRIPTIONS||'[]'),
       maxSubscriptions:Number(env.FUNDED_LIVE_MAX_SUBSCRIPTIONS||512),reconcileIntervalMs:Number(env.FUNDED_LIVE_RECONCILE_MS||30000),
       getAccounts:async()=>discoverLiveAccounts({cluster,state:await store?.read()||{},mints:liveHandle.liveHub?.demandedMints()||[],displayMarkets:accountState.markets(),primary:await getPrimaryRich?.()||{fundedMint:env.FUNDED_TOKEN_MINT,pool:env.FUNDED_SWAP_POOL}}),
       onAccount:(address,info,freshness)=>accountState.write(address,info,freshness),onRemove:address=>accountState.remove(address)});
     accountFeed=feed;attempt=0;if(closed)await feed.stop();else void feed.reconcile();
   }catch{
     console.error(JSON.stringify({event:'live_account_feed_unavailable',cluster}));
     retryTimer=setTimeout(()=>{void startFeed();},Math.min(60000,1000*2**Math.min(attempt++,6))+Math.random()*250);retryTimer.unref?.();
   }finally{starting=false;}
 }
 void startFeed();
 server.on('close',()=>{closed=true;stopMarketDiscovery();clearTimeout(demandTimer);clearTimeout(retryTimer);void accountFeed?.stop();onClose();});
 installRpcWebsocketProxy(server,{upstreamUrl:env.FUNDED_RPC_GATEWAY_WS_URL||solanaRpcUrl.replace(/^http/,'ws'),allowedOrigin:env.CORS_ORIGIN||env.PUBLIC_APP_URL,readOnly:deploymentCluster(env)==='mainnet-beta'});
 // Live data layer: cached public reads, /api/live/boot and the /api/live push socket.
 installRewardShutdown({server,handle:liveHandle});
 server.headersTimeout=10000;server.requestTimeout=30000;server.timeout=120000;
 // Proxies reuse idle connections (cloudflared up to 90 s, Caddy up to 2 min). If the app
 // closes one first (Node's default is 5 s), requests sent on it are reset and answered 502,
 // so idle connections stay open longer than the proxies keep them.
 server.keepAliveTimeout=PROXY_KEEP_ALIVE_MS;
 server.listen(port,host,()=>console.log(`richpad.fun app listening on http://${host}:${server.address().port}`));
 return server;
}
