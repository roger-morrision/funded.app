import {drainAutomaticRewardTransactions} from './automatic-reward-store.mjs';
import {createProcessLifecycle} from './process-lifecycle.mjs';

export function installRewardShutdown({server,handle,signals=process,drain=drainAutomaticRewardTransactions,
  exit=code=>process.exit(code),logger=console,lifecycle=createProcessLifecycle(),participants,startup,startupSignals}) {
  if(typeof handle!=='function'||server.listenerCount('request'))throw new TypeError('Shutdown must own HTTP request admission.');
  if(participants&&['stop','drain','close'].some(name=>typeof participants[name]!=='function'))throw new TypeError('Complete shutdown participants required.');
  let shuttingDown=false,handlerFailed=false,connectionsClosed=false;
  const connections=new Set();
  server.on('connection',socket=>{
    if(connectionsClosed){socket.destroy();return;}
    connections.add(socket);socket.once('close',()=>connections.delete(socket));
  });
  const handlers=new Set(),writeResponses=new Set();
  const track=(set,pending)=>{
    set.add(pending);
    void pending.then(()=>set.delete(pending),()=>{handlerFailed=true;set.delete(pending);});
    return pending;
  };
  server.on('request',(req,res)=>{
    // server.close stops new connections; existing keepalive/pipelined sockets
    // must also stop admitting work before the ledger can be sealed.
    if(shuttingDown){res.writeHead(503,{'connection':'close'});res.end();return;}
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      track(writeResponses,new Promise(resolve=>{
        res.once('finish',resolve);res.once('close',resolve);
      }));
    }
    // A client disconnect/response finish does not prove its async handler has
    // completed. Even GET handlers can perform writes (e.g. auth callbacks).
    track(handlers,lifecycle.runRoot({group:'http',name:'request'},()=>Promise.resolve().then(()=>handle(req,res))));
  });
  const stop=signal=>{
    if(shuttingDown)return;shuttingDown=true;
    let stage='admission';
    lifecycle.sealRoots(['http','worker','maintenance','feed']);
    logger.log(JSON.stringify({event:'reward_shutdown_started',signal,handlers:handlers.size,writeResponses:writeResponses.size}));
    const requestsClosed=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    // Attach the rejection handler now, while waiting for admitted handlers.
    void requestsClosed.catch(()=>{});
    void (async()=>{
      participants?.stop();
      stage='http-handlers';
      if(handlerFailed)throw new Error('HTTP handler completion unconfirmed.');
      await Promise.all([...handlers,...writeResponses]);
      if(handlerFailed)throw new Error('HTTP handler completion unconfirmed.');
      // Accepted handlers can create a detached actor after an await. Seal only
      // after every handler has returned, then join its actual operation tree.
      lifecycle.sealRoots(['claim']);
      stage='financial-work';
      await lifecycle.drain(['http','worker','maintenance','claim']);
      await participants?.drain();
      stage='ledger';
      await drain();
      stage='read-work';
      await participants?.drainReads?.();
      lifecycle.sealRoots(['operation']);
      await lifecycle.drain(['operation','feed']);
      stage='stores';
      await participants?.close();
      await participants?.closeConnections?.();
      // All admitted application logic and mutating responses have finished.
      // Only readonly responses or sockets without admitted work can remain.
      // Close these before awaiting server.close, otherwise a stream can pin it.
      stage='http-connections';connectionsClosed=true;
      const closedSockets=[...connections].map(socket=>new Promise(resolve=>socket.once('close',resolve)));
      server.closeAllConnections();
      // closeAllConnections excludes upgraded sockets. Leaving a live push or
      // RPC WebSocket open can pin server.close until Docker forcibly stops us.
      // Only close them after admitted handlers and durable writes have drained.
      for(const socket of connections)socket.destroy();
      await Promise.all(closedSockets);
      await requestsClosed;
      logger.log(JSON.stringify({event:'reward_ledger_drained',signal}));
      exit(0);
    })().catch(()=>logger.error(JSON.stringify({event:'reward_shutdown_failed',signal,stage,code:'DRAIN_UNCONFIRMED'})));
  };
  // Repeated signals must not fall through to default process termination while
  // a mutation or ledger write is pending.
  const handlersBySignal=new Map();
  let ready=!startup,startupSignal;
  function registerSignalHandlers(){
    for(const signal of ['SIGTERM','SIGINT']){
      const onSignal=()=>{if(ready)stop(signal);else startupSignal??=signal;};
      handlersBySignal.set(signal,onSignal);
      signals.on(signal,onSignal);
    }
  }
  if(!startupSignals)registerSignalHandlers();
  function removeSignalHandlers(){
    for(const [signal,handler] of handlersBySignal)signals.removeListener(signal,handler);
  }
  if(startup)void startup.then(started=>{
    ready=started;
    if(!ready)return;
    if(startupSignals){
      registerSignalHandlers();
      startupSignals.handoff(stop);
    }else if(startupSignal)stop(startupSignal);
  });
  return removeSignalHandlers;
}
