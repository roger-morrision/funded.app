import {WebSocket,WebSocketServer} from 'ws';
import {readOnlyRpcSubscription} from './network-write-policy.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
import {hasSelectedDevnetGeneration} from './custody-legacy-signer-boundary.mjs';

function parseRpcFrame(bytes){
  try{return JSON.parse(bytes.toString());}catch{return undefined;}
}

function rpcId(message){
  if(message?.jsonrpc!=='2.0')return undefined;
  return typeof message.id==='string'||Number.isSafeInteger(message.id)?message.id:undefined;
}

function unconfirmedForward(){
  return Object.assign(new Error('RPC forward completion unconfirmed.'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
}

export function installRpcWebsocketProxy(server,{upstreamUrl,allowedOrigin,readOnly=false,lifecycle=processLifecycle,env=process.env}={}){
  if(!upstreamUrl)return;
  const target=new URL(upstreamUrl);if(!['ws:','wss:'].includes(target.protocol))throw Error('Invalid RPC WebSocket target');
  const sockets=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
  const connections=new Set(),forwarding=new Set(),financialForwards=new Set();
  let sealed=false,failed=false,socketClosure;

  function markUnconfirmed(){
    if(failed)return;
    failed=true;
    lifecycle.recordFailure({group:'operation',name:'rpc-websocket-forward'});
  }

  function forward(remote,responses,bytes,request){
    if(sealed)return;
    if((readOnly||hasSelectedDevnetGeneration(env))&&!readOnlyRpcSubscription(request))return;
    const messages=Array.isArray(request)?request:[request];
    const financial=!messages.length||messages.some(message=>!readOnlyRpcSubscription(message));
    const pending=lifecycle.runRoot({group:'operation',name:'rpc-websocket-forward'},()=>{
      const completions=[];
      if(!messages.length)markUnconfirmed();
      for(const message of messages){
        const writable=!readOnlyRpcSubscription(message);
        const id=typeof message?.method==='string'?rpcId(message):undefined;
        if(id===undefined){
          if(writable)markUnconfirmed();
          continue;
        }
        const previous=responses.get(id);
        if(previous===null||(previous&&(writable||previous.some(entry=>entry.writable)))){
          // Reused in-flight IDs cannot identify which request received a reply.
          markUnconfirmed();
          for(const entry of previous||[])entry.resolve();
          responses.set(id,null);
          continue;
        }
        const entry={id,writable,...Promise.withResolvers()};
        if(previous)previous.push(entry);
        else responses.set(id,[entry]);
        completions.push(entry);
      }
      const sent=Promise.withResolvers();
      function sendFailed(){
        if(financial)markUnconfirmed();
        for(const entry of completions){
          const outstanding=responses.get(entry.id);
          if(outstanding){
            const remaining=outstanding.filter(candidate=>candidate!==entry);
            if(remaining.length)responses.set(entry.id,remaining);
            else responses.delete(entry.id);
          }
          entry.resolve();
        }
        sent.resolve();
      }
      try {
        // A successful local send only confirms a socket write. The upstream
        // response handler releases each correlated request from the census.
        remote.send(bytes,{binary:false},error=>{if(error)sendFailed();else sent.resolve();});
      }catch{sendFailed();}
      return Promise.all([sent.promise,...completions.map(({promise})=>promise)]);
    });
    forwarding.add(pending);
    if(financial)financialForwards.add(pending);
    const release=()=>{forwarding.delete(pending);financialForwards.delete(pending);};
    void pending.then(release,release);
  }

  function upgrade(request,socket,head){
    if(sealed){socket.destroy();return;}
    // Other upgrade paths (/api/live) have their own handler, which also closes unknown paths.
    if(new URL(request.url,'http://localhost').pathname!=='/api/solana/ws'){if(!server.listeners('upgrade').some(listener=>listener.liveData))socket.destroy();return;}
    const origin=request.headers.origin;
    let allowed=origin===allowedOrigin;
    try{allowed||=['http:','https:'].includes(new URL(origin).protocol)&&['localhost','127.0.0.1'].includes(new URL(origin).hostname);}catch{}
    if(!allowed){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
    sockets.handleUpgrade(request,socket,head,client=>{
      const remote=new WebSocket(target,{perMessageDeflate:false,handshakeTimeout:10000,maxPayload:16384});
      const backlog=[],responses=new Map();
      let pendingBytes=0;
      function discardBacklog(){
        backlog.length=0;
        pendingBytes=0;
      }
      const connection={remote,discardBacklog};
      connections.add(connection);

      const hasFinancialResponse=()=>[...responses.values()].some(entries=>entries?.some(entry=>entry.writable));
      let clientDisconnected=false;
      const closeOrphan=()=>{if(clientDisconnected&&!sealed&&!hasFinancialResponse())remote.terminate();};
      client.on('message',bytes=>{
        if(sealed)return;
        const message=parseRpcFrame(bytes);
        if((readOnly||hasSelectedDevnetGeneration(env))&&!readOnlyRpcSubscription(message)){
          client.send(JSON.stringify({jsonrpc:'2.0',id:message?.id??null,error:{code:-32600,message:'Only read-only RPC subscriptions are enabled.'}}));
          return;
        }
        if(remote.readyState===WebSocket.OPEN)forward(remote,responses,bytes,message);
        else if(remote.readyState===WebSocket.CONNECTING&&pendingBytes+bytes.length<=32768){
          backlog.push({bytes,message});
          pendingBytes+=bytes.length;
        }else client.close(1013,'RPC connection busy');
      });
      remote.on('open',()=>{
        if(!sealed)for(const {bytes,message} of backlog)forward(remote,responses,bytes,message);
        discardBacklog();
      });
      remote.on('message',bytes=>{
        const frame=parseRpcFrame(bytes);
        for(const response of Array.isArray(frame)?frame:[frame]){
          const id=rpcId(response),entries=responses.get(id);
          if(!entries||Object.hasOwn(response,'method'))continue;
          if(Object.hasOwn(response,'result')===Object.hasOwn(response,'error'))continue;
          if(Object.hasOwn(response,'error')&&(!Number.isInteger(response.error?.code)||typeof response.error?.message!=='string'))continue;
          entries.shift().resolve();
          if(!entries.length)responses.delete(id);
        }
        if(client.readyState===WebSocket.OPEN)client.send(bytes,{binary:false});
        closeOrphan();
      });
      function failPending(){
        if(hasFinancialResponse())markUnconfirmed();
        for(const entries of responses.values())for(const entry of entries||[])entry.resolve();
        responses.clear();
      }
      function clientGone(){
        discardBacklog();
        clientDisconnected=true;
        for(const [id,entries] of responses){
          if(!entries)continue;
          const remaining=entries.filter(entry=>{
            if(!entry.writable)entry.resolve();
            return entry.writable;
          });
          if(remaining.length)responses.set(id,remaining);
          else responses.delete(id);
        }
        closeOrphan();
      }
      client.on('close',clientGone);
      client.on('error',()=>{
        client.terminate();
        clientGone();
      });
      remote.on('close',()=>{
        connections.delete(connection);
        failPending();
        client.close();
      });
      remote.on('error',()=>{
        failPending();
        client.terminate();
        remote.terminate();
      });
    });
  }

  function close(){
    if(sealed)return;
    sealed=true;
    for(const {discardBacklog} of connections)discardBacklog();
  }

  function closeTransports(){
    if(socketClosure)return socketClosure;
    close();
    const transports=[...sockets.clients,...Array.from(connections,({remote})=>remote)]
      .filter(socket=>socket.readyState!==WebSocket.CLOSED);
    const transportClosures=transports.map(socket=>new Promise(resolve=>socket.once('close',resolve)));
    const serverClosure=new Promise(resolve=>sockets.close(resolve));
    socketClosure=Promise.all([serverClosure,...transportClosures]).then(([error])=>{
      if(error)throw Error('RPC WebSocket server close failed.');
    });
    for(const socket of transports)socket.terminate();
    return socketClosure;
  }

  async function drainForwards(pending){
    while(pending.size)await Promise.allSettled([...pending]);
    if(failed)throw unconfirmedForward();
  }

  server.on('upgrade',upgrade);
  // The preview server has no staged shutdown participant.
  server.once('close',()=>{if(!sealed)void closeTransports().catch(()=>{});});
  return Object.defineProperties(close,{
    drain:{value:()=>drainForwards(forwarding)},
    drainFinancial:{value:()=>drainForwards(financialForwards)},
    closeTransports:{value:closeTransports},
  });
}
