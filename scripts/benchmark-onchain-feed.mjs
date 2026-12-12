import {createServer} from 'node:http';
import {once} from 'node:events';
import {writeFile} from 'node:fs/promises';
import {WebSocket} from 'ws';
import {installLiveData} from '../server/live/install.mjs';
import {startLiveAccountFeed} from '../server/live/account-feed.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

// Real local account-feed -> invalidation -> HTTP refresh -> browser WebSocket
// delivery. Provider notifications are synthetic: this excludes network finality.
const mint='11111111111111111111111111111111',path=`/api/tokens/${mint}/onchain`;
async function benchmark(cluster){
  let callback,version=0,freshness=null,reads=0;
  const server=createServer();
  const handle=installLiveData({server,handle:(_req,res)=>{
    reads++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({version,freshness}));
  }});
  server.on('request',handle);server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  const socket=new WebSocket(origin.replace('http:','ws:')+'/api/live',{origin});
  const feed=await startLiveAccountFeed({cluster,rpcUrl:'synthetic',wsUrl:'wss://example.invalid',accounts:[{address:mint,mint}],
    connectionFactory:()=>({getGenesisHash:async()=>SOLANA_GENESIS[cluster],onAccountChange:(_address,cb)=>{callback=cb;return 1;},removeAccountChangeListener:async()=>{}}),
    onAccount:(_address,account,event)=>{version=account.lamports;freshness=event;}});
  try{
    await once(socket,'open');const first=once(socket,'message');socket.send(JSON.stringify({op:'sub',paths:[path]}));await first;
    const timings=[];
    for(let i=1;i<=12;i++){
      const next=once(socket,'message'),started=performance.now();
      callback({data:Buffer.from([i]),lamports:i,owner:mint,executable:false},{slot:i});
      const [bytes]=await next;const message=JSON.parse(bytes);
      if(message.body?.version!==i||message.freshness?.sourceSlot!==i)throw Error('Feed lost an update or its provenance.');
      timings.push(performance.now()-started);
    }
    timings.sort((a,b)=>a-b);
    return {cluster,events:timings.length,handlerReads:reads,p50Ms:Math.round(timings[5]),p95Ms:Math.round(timings[11]),maxMs:Math.round(timings.at(-1))};
  }finally{await feed.stop();socket.terminate();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
const result={checkedAt:new Date().toISOString(),scope:'Local synthetic provider events; excludes provider/network/finality latency.',results:[]};
for(const cluster of ['devnet','mainnet-beta'])result.results.push(await benchmark(cluster));
console.log(JSON.stringify(result,null,2));
if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(result,null,2)+'\n');
