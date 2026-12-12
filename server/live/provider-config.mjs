import {readFile as readSecretFile} from 'node:fs/promises';

// Reuse the deployment's provider credential through a read-only secret mount.
// Values stay in server memory and are never part of browser builds or status.
export async function liveAccountProvider({env=process.env,rpcUrl,readFile=readSecretFile}={}){
  const wsRpcUrl=env.FUNDED_LIVE_ACCOUNT_RPC_URL||
    (env.FUNDED_LIVE_ACCOUNT_RPC_URL_FILE?(await readFile(env.FUNDED_LIVE_ACCOUNT_RPC_URL_FILE,'utf8')).trim():undefined);
  if(wsRpcUrl&&!['https:','http:'].includes(new URL(wsRpcUrl).protocol))throw Error('Invalid live account RPC configuration.');
  const wsUrl=env.FUNDED_LIVE_ACCOUNT_WS_URL||
    (wsRpcUrl?wsRpcUrl.replace(/^http/,'ws'):
      env.FUNDED_RPC_GATEWAY_ENABLED!=='true'&&!env.FUNDED_RPC_GATEWAY_WS_URL&&rpcUrl?rpcUrl.replace(/^http/,'ws'):null);
  return {wsUrl,wsRpcUrl};
}
