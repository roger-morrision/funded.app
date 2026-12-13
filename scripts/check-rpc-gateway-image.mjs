import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRpcGateway} from '../server/rpc-gateway.mjs';
import {createRpcGatewayServer} from '../server/rpc-gateway-server.mjs';

const gateway=createRpcGateway({transport:()=>assert.fail('Image probe must not dispatch to a provider.')});
const server=createRpcGatewayServer({gateway});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const id='gateway-image-probe';
  const response=await fetch(`http://127.0.0.1:${server.address().port}/`,{
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id,method:'sendTransaction'}),
    signal:AbortSignal.timeout(5000),
  });
  assert.equal(response.status,400);
  assert.equal(response.headers.get('x-funded-rpc-write-outcome'),'v1-unsent');
  const message=await response.json();
  assert.equal(message.id,id);
  assert.equal(message.error?.code,-32600);
  assert.equal(gateway.stats().upstreamRequests,0);
  console.log('RPC gateway image reported a proven refusal with zero upstream requests.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  gateway.close();
}
