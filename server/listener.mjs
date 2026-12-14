import {startLiveAccountFeed} from './live/account-feed.mjs';
import {createServer} from 'node:http';
import {installRpcWebsocketProxy} from './rpc-websocket-proxy.mjs';
import {installRewardShutdown} from './reward-shutdown.mjs';
import {deploymentCluster} from './network-write-policy.mjs';
import {installLiveData} from './live/install.mjs';
import {discoverLiveAccounts} from './live/discovery.mjs';
import {displayAccountsForCluster} from './live/account-state.mjs';
import {liveAccountProvider} from './live/provider-config.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import {requireApplicationShutdown} from './application-shutdown.mjs';
import {hasSelectedDevnetGeneration} from './custody-legacy-signer-boundary.mjs';
import {requireDevnetResetPreview,createDevnetResetPreviewBoundary,refuseDevnetResetPreviewTransport} from './devnet-reset-preview.mjs';

export const PROXY_KEEP_ALIVE_MS=125_000;

export async function startAppListener({port,host,handle,solanaRpcUrl,store,getPrimaryRich,onClose=()=>{},env=process.env,
 shutdownServices,standalone=false,lifecycle=processLifecycle,signals=process,exit,logger,onStartupFailure,startupSignals}){
 const resetPreview=requireDevnetResetPreview(env);
 const shutdownControllers=standalone?[]:requireApplicationShutdown({services:shutdownServices,store});
 const server=createServer();
 const feedLifecycle=createWorkerLifecycle({name:'live-account-feed',group:'feed',lifecycle});
 let accountFeed,closed=false,demandTimer,retryTimer,starting=false,attempt=0;
 let cluster,accountState,stopMarketDiscovery,liveHandle,closeRpc;
 const onDemand=()=>{if(!closed&&!demandTimer)demandTimer=feedLifecycle.timeout(async()=>{demandTimer=null;await accountFeed?.reconcile();},250);};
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
     accountFeed=feed;attempt=0;if(closed)await feed.stop();else await feed.reconcile();
   }catch{
     console.error(JSON.stringify({event:'live_account_feed_unavailable',cluster}));
     if(!closed){retryTimer=feedLifecycle.timeout(startFeed,Math.min(60000,1000*2**Math.min(attempt++,6))+Math.random()*250);retryTimer?.unref?.();}
   }finally{starting=false;}
 }
 let feedStop,onClosed;
 const stopReads=()=>{
   if(closed)return;closed=true;stopMarketDiscovery?.();clearTimeout(demandTimer);clearTimeout(retryTimer);
   feedLifecycle.stop();liveHandle?.stop();closeRpc?.();
   feedStop=Promise.resolve().then(()=>accountFeed?.stop());void feedStop.catch(()=>{});
   onClosed=Promise.resolve().then(onClose);void onClosed.catch(()=>{});
 };
 const stop=()=>{
   if(closed)return;
   stopReads();
   for(const controller of shutdownControllers)controller.stop();
 };
 async function drainReads(){
   const settled=await Promise.allSettled([feedLifecycle.drain(),feedStop,onClosed,liveHandle?.drain(),closeRpc?.drain()]);
   if(settled.some(result=>result.status==='rejected'))throw Error('Read completion unconfirmed.');
 }
 async function closeConnections(){
   const settled=await Promise.allSettled([liveHandle?.closeTransports(),closeRpc?.closeTransports()]);
   if(settled.some(result=>result.status==='rejected'))throw Error('Transport closure unconfirmed.');
 }
 const startup=Promise.withResolvers();
 // Live data layer: cached public reads, /api/live/boot and the /api/live push socket.
 const removeSignalHandlers=installRewardShutdown({server,handle:(req,res)=>liveHandle(req,res),
   lifecycle,signals,exit,logger,startup:startup.promise,startupSignals,participants:{stop,
   async drain(){
     const settled=await Promise.allSettled([...shutdownControllers.map(controller=>controller.drain()),closeRpc?.drainFinancial()]);
     if(settled.some(result=>result.status==='rejected'))throw Error('Application work completion unconfirmed.');
   },drainReads,async close(){if(!standalone){await Promise.all(shutdownControllers.map(controller=>controller.close?.()));await store.close();}},
   closeConnections,
 }});
 server.headersTimeout=10000;server.requestTimeout=30000;server.timeout=120000;
 // Proxies reuse idle connections (cloudflared up to 90 s, Caddy up to 2 min). If the app
 // closes one first (Node's default is 5 s), requests sent on it are reset and answered 502,
 // so idle connections stay open longer than the proxies keep them.
 server.keepAliveTimeout=PROXY_KEEP_ALIVE_MS;
 try{
   cluster=deploymentCluster(env);
   if(resetPreview){
     server.on('upgrade',refuseDevnetResetPreviewTransport);server.on('connect',refuseDevnetResetPreviewTransport);
     liveHandle=createDevnetResetPreviewBoundary({env,handle});
   }else{
   if(hasSelectedDevnetGeneration(env))server.on('connect',refuseDevnetResetPreviewTransport);
   closeRpc=installRpcWebsocketProxy(server,{upstreamUrl:env.FUNDED_RPC_GATEWAY_WS_URL||solanaRpcUrl.replace(/^http/,'ws'),
     allowedOrigin:env.CORS_ORIGIN||env.PUBLIC_APP_URL,readOnly:cluster==='mainnet-beta',lifecycle,env});
   accountState=displayAccountsForCluster(cluster);
   stopMarketDiscovery=accountState.onMarket(onDemand);
   liveHandle=installLiveData({server,handle,env,onDemand,getFeedStats:()=>({...accountFeed?.stats(),enabled:Boolean(accountFeed),cache:accountState.stats()})});
   }
   let bindError,bound;
   try{
     await new Promise((resolve,reject)=>{
       bindError=reject;bound=resolve;
       server.once('error',bindError);
       server.listen(port,host,bound);
     });
   }finally{
     server.removeListener('error',bindError);
     server.removeListener('listening',bound);
   }
   server.on('close',stop);
   startup.resolve(true);
   if(!resetPreview)void feedLifecycle.run(startFeed).catch(()=>{});
 }catch(error){
   startup.resolve(false);
   stopReads();
   const listenerDrain=(async()=>{
     const closure=server.listening?new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve())):undefined;
     const settled=await Promise.allSettled([closure,drainReads()]);
     await closeConnections();
     if(settled.some(result=>result.status==='rejected'))throw Error('Listener completion unconfirmed.');
   })();
   const rollback=onStartupFailure?onStartupFailure(listenerDrain):listenerDrain.then(()=>true);
   if(await rollback.catch(()=>false))removeSignalHandlers();
   throw error;
 }
 console.log(`richpad.fun app listening on http://${host}:${server.address().port}`);
 return server;
}
