import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

async function builtModule(path,preview){
 const bundle=await build({entryPoints:[fileURLToPath(new URL('../../'+path,import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser',define:{'import.meta.env':JSON.stringify({VITE_READ_ONLY_PREVIEW:String(preview)})},logLevel:'silent'});
 return import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
}
test('read-only browser builds never start live sockets or send queued RPC reads mutations or public fallback',async()=>{
 const live=await builtModule('src/lib/live-socket.js',true),rpc=await builtModule('src/features/shared/rpc-read-scheduler.js',true);let sockets=0,sends=0;
 class Socket{constructor(){sockets++;}close(){}}
 const handle=live.startLiveSocket({WebSocketImpl:Socket});handle?.close();delete globalThis.__richpadLiveSocket;
 assert.equal(sockets,0);assert.equal(handle,null);
 const scheduled=rpc.createRpcReadScheduler({cluster:'devnet',fetch:async()=>{sends++;throw Error('Network must remain untouched');}});
 for(const body of [JSON.stringify({method:'getBalance',params:['wallet']}),JSON.stringify({method:'sendTransaction',params:['wire']}),'malformed'])
  await assert.rejects(scheduled('https://fixture.invalid/api/solana/rpc',{method:'POST',body}),/read-only preview/i);
 assert.equal(sends,0);
});
test('ordinary browser builds retain live sockets and exact scheduled reads on Devnet and Mainnet',async()=>{
 const live=await builtModule('src/lib/live-socket.js',false),rpc=await builtModule('src/features/shared/rpc-read-scheduler.js',false);let sockets=0;
 class Socket{constructor(){sockets++;}close(){}}
 const handle=live.startLiveSocket({WebSocketImpl:Socket});try{assert.equal(sockets,1);}finally{handle?.close();delete globalThis.__richpadLiveSocket;}
 for(const cluster of ['devnet','mainnet-beta']){
  let sends=0;const response=new Response(JSON.stringify({jsonrpc:'2.0',id:1,result:42}),{status:200,headers:{'content-type':'application/json'}});
  const scheduled=rpc.createRpcReadScheduler({cluster,fetch:async()=>{sends++;return response;}});
  const actual=await scheduled('https://fixture.invalid/api/solana/rpc',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getSlot',params:[]})});
  assert.equal(actual,response);assert.equal(sends,1);
 }
});
