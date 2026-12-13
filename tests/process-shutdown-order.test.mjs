import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {installRewardShutdown} from '../server/reward-shutdown.mjs';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
const turn=()=>new Promise(r=>setImmediate(r));
class Response extends EventEmitter{writeHead(){}end(){this.emit('finish');}}

test('shutdown seals scheduling before HTTP and joins late claims and raw sends before stores',async()=>{
  const lifecycle=createProcessLifecycle(),server=new EventEmitter(),signals=new EventEmitter(),events=[];
  const http=deferred(),raw=deferred();let exit;
  server.close=done=>done();server.closeAllConnections=()=>events.push('sockets');
  installRewardShutdown({server,signals,lifecycle,handle:async(req,res)=>{
    await http.promise;
    void lifecycle.runRoot({group:'claim',name:'202'},scope=>{void scope.runChild('raw-send',()=>raw.promise);});
    res.end();
  },participants:{stop(){events.push('stop');},async drain(){events.push('workers');},async close(){events.push('pg-close');}},
  drain:async()=>events.push('file'),exit:code=>{exit=code;},logger:{log(){},error:e=>events.push(JSON.parse(e).code)}});
  server.emit('request',{method:'POST'},new Response());await turn();signals.emit('SIGTERM');signals.emit('SIGINT');
  assert.deepEqual(events,['stop']);http.resolve();await turn();assert.equal(exit,undefined);assert.equal(lifecycle.isSealed('claim'),true);
  raw.resolve();await turn();assert.equal(exit,0);assert.deepEqual(events,['stop','workers','file','pg-close','sockets']);
  assert.equal(lifecycle.stats().active,0);
});

test('participant drain failure refuses FILE closure and ordinary success',async()=>{
  const lifecycle=createProcessLifecycle(),server=new EventEmitter(),signals=new EventEmitter(),events=[];
  server.close=done=>done();server.closeAllConnections=()=>events.push('sockets');
  installRewardShutdown({server,signals,lifecycle,handle(){},participants:{stop(){},async drain(){throw Error('private');},async close(){events.push('close');}},
    drain:async()=>events.push('file'),exit:()=>events.push('exit'),logger:{log(){},error:e=>events.push(JSON.parse(e).code)}});
  signals.emit('SIGTERM');await turn();assert.deepEqual(events,['DRAIN_UNCONFIRMED']);
});

test('shutdown waits for socket close event even when stream closed flag is already set',async()=>{
  const server=new EventEmitter(),signals=new EventEmitter(),socket=new EventEmitter();let exit;
  socket.closed=true;socket.destroy=()=>{};server.close=done=>done();server.closeAllConnections=()=>{};
  installRewardShutdown({server,signals,handle(){},drain:async()=>{},exit:code=>{exit=code;},logger:{log(){},error(){}}});
  server.emit('connection',socket);signals.emit('SIGTERM');await turn();assert.equal(exit,undefined);
  socket.emit('close');await turn();assert.equal(exit,0);
});
