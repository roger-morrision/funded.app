import test from 'node:test';
import assert from 'node:assert/strict';
import { startAppListener, PROXY_KEEP_ALIVE_MS } from '../server/listener.mjs';
import {EventEmitter,once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';
import {APPLICATION_SHUTDOWN_ROLES} from '../server/application-shutdown.mjs';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
import {createAutomaticRewardFileRepository} from '../server/automatic-reward-file-repository.mjs';

test('idle connections outlive the proxies that reuse them, so reused sockets are not reset (502)', async t => {
  const server = await startAppListener({standalone:true,port: 0, host: '127.0.0.1', solanaRpcUrl: 'http://127.0.0.1:1',
    env: { FUNDED_LIVE_DATA: 'false' }, handle: (_req, res) => { res.writeHead(200); res.end('ok'); } });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  // cloudflared keeps idle origin connections for 90 s and Caddy for 120 s.
  assert.ok(PROXY_KEEP_ALIVE_MS > 120_000);
  assert.equal(server.keepAliveTimeout, PROXY_KEEP_ALIVE_MS);
  // Slow-header protection is unchanged.
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.requestTimeout, 30_000);
});

test('listener joins a forwarded WebSocket write before closing FILE admission and keeps transport through PG closure',
  {timeout:5000},async t=>{
    const directory=await mkdtemp(join(tmpdir(),'rpc-file-stage-'));
    const file=createAutomaticRewardFileRepository(join(directory,'ledger.json'));
    const upstream=createServer();
    const remote=new WebSocketServer({server:upstream});
    const signals=new EventEmitter(),lifecycle=createProcessLifecycle();
    const closing=Promise.withResolvers(),closed=Promise.withResolvers(),exited=Promise.withResolvers();
    const errors=[];
    let app,client;
    t.after(async()=>{
      closed.resolve();
      client?.terminate();
      for(const socket of remote.clients)socket.terminate();
      app?.close();
      remote.close();upstream.close();
      await rm(directory,{recursive:true,force:true});
    });
    upstream.listen(0,'127.0.0.1');
    await once(upstream,'listening');
    const controller={stop(){},async drain(){}};
    app=await startAppListener({port:0,host:'127.0.0.1',solanaRpcUrl:'http://127.0.0.1:1',
      env:{FUNDED_LIVE_DATA:'false',FUNDED_RPC_GATEWAY_WS_URL:`ws://127.0.0.1:${upstream.address().port}`},
      handle:(_req,res)=>res.end(),lifecycle,signals,exit:exited.resolve,logger:{log(){},error:line=>errors.push(line)},
      shutdownServices:Object.fromEntries(APPLICATION_SHUTDOWN_ROLES.map(role=>[role,controller])),
      store:{async close(){closing.resolve();await closed.promise;}},
    });
    const connected=once(remote,'connection');
    client=new WebSocket(`ws://127.0.0.1:${app.address().port}/api/solana/ws`,{origin:'http://localhost'});
    await once(client,'open');
    const [socket]=await connected;
    const received=once(socket,'message');
    client.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'sendTransaction',params:['original']}));
    await received;
    signals.emit('SIGTERM');
    await new Promise(setImmediate);
    assert.equal(await file.transaction(()=> 'FILE still admitting'), 'FILE still admitting');
    const disconnected=once(client,'close');
    client.close();
    await disconnected;
    assert.equal(socket.readyState,WebSocket.OPEN);
    socket.send(JSON.stringify({jsonrpc:'2.0',id:1,result:'acknowledged'}));
    await closing.promise;
    await assert.rejects(file.transaction(()=>{}),/restarting/);
    assert.equal(socket.readyState,WebSocket.OPEN);
    closed.resolve();
    assert.equal(await exited.promise,0);
    assert.deepEqual(errors,[]);
});
