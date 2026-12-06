import {startLiveAccountFeed} from './live/account-feed.mjs';
import {createServer} from 'node:http';
import {installRpcWebsocketProxy} from './rpc-websocket-proxy.mjs';
import {installRewardShutdown} from './reward-shutdown.mjs';
import {deploymentCluster} from './network-write-policy.mjs';
import {installLiveData} from './live/install.mjs';

export const PROXY_KEEP_ALIVE_MS=125_000;

export function startAppListener({port,host,handle,solanaRpcUrl,env=process.env}){
 const server=createServer();
 let accountFeed,closed=false;
 // Explicit provider WebSocket configuration is optional; the shared gateway's
 // signature-only WebSocket cannot provide account subscriptions.
 if(env.FUNDED_LIVE_ACCOUNT_WS_URL){
   const accounts=JSON.parse(env.FUNDED_LIVE_ACCOUNT_SUBSCRIPTIONS||'[]');
   void startLiveAccountFeed({rpcUrl:solanaRpcUrl,wsUrl:env.FUNDED_LIVE_ACCOUNT_WS_URL,
     accounts,cluster:deploymentCluster(env)}).then(feed=>{accountFeed=feed;if(closed)void feed.stop();})
     .catch(()=>console.error(JSON.stringify({event:'live_account_feed_unavailable'})));
 }
 server.on('close',()=>{closed=true;void accountFeed?.stop();});
 installRpcWebsocketProxy(server,{upstreamUrl:env.FUNDED_RPC_GATEWAY_WS_URL||solanaRpcUrl.replace(/^http/,'ws'),allowedOrigin:env.CORS_ORIGIN||env.PUBLIC_APP_URL,readOnly:deploymentCluster(env)==='mainnet-beta'});
 // Live data layer: cached public reads, /api/live/boot and the /api/live push socket.
 installRewardShutdown({server,handle:installLiveData({server,handle,env})});
 server.headersTimeout=10000;server.requestTimeout=30000;server.timeout=120000;
 // Proxies reuse idle connections (cloudflared up to 90 s, Caddy up to 2 min). If the app
 // closes one first (Node's default is 5 s), requests sent on it are reset and answered 502,
 // so idle connections stay open longer than the proxies keep them.
 server.keepAliveTimeout=PROXY_KEEP_ALIVE_MS;
 server.listen(port,host,()=>console.log(`richpad.fun app listening on http://${host}:${server.address().port}`));
 return server;
}
