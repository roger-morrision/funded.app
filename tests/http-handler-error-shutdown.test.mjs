import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {applyHttpPolicy, invalidRequest, publicError, transientDependencyCode} from '../server/http-policy.mjs';
import {mainnetMutationBlocked} from '../server/network-write-policy.mjs';
import {installRewardShutdown} from '../server/reward-shutdown.mjs';

// Execute the entrypoint's actual handler and JSON responder without booting an
// app, loading credentials or listening. Only the failing policy read is a stub.
async function failingHandler(logs) {
  const source=await readFile(new URL('../server/index.mjs',import.meta.url),'utf8');
  const start=source.indexOf('async function handle(req, res) {');
  const end=source.indexOf('\nawait startApplicationServices',start);
  assert(start>=0&&end>start,'Entrypoint handler boundary must remain identifiable.');
  const responder=source.match(/^function json\(res, status, body\).*$/m)?.[0];
  assert(responder,'The actual JSON responder is required.');
  const factory=new Function('applyHttpPolicy','invalidRequest','publicError','transientDependencyCode',
    'mainnetMutationBlocked','solanaCluster','publicFeePolicy','store','console',
    `${responder}\nreturn (${source.slice(start,end).trim()});`);
  return factory(applyHttpPolicy,invalidRequest,publicError,transientDependencyCode,
    mainnetMutationBlocked,'devnet',async()=>{
      throw new Error('SYNTHETIC_INTERNAL_FAILURE https://fixture.invalid/?private=do-not-log');
    },{}, {error:line=>logs.push(JSON.parse(line))});
}

class Response extends EventEmitter {
  headers={}; headersSent=false; destroyed=false;
  setHeader(name,value) { this.headers[name.toLowerCase()]=value; }
  writeHead(status,headers) { this.statusCode=status; for(const [name,value] of Object.entries(headers))this.setHeader(name,value); this.headersSent=true; }
  end(body) { this.body=body; this.emit('finish'); }
}
const request=()=>({method:'GET',url:'/api/fee-policy?request=not-for-logs',headers:{},complete:true});

test('actual HTTP handler returns a sanitized internal error and logs its request path without rejecting',async()=>{
  const logs=[],handle=await failingHandler(logs),response=new Response();
  await handle(request(),response);
  assert.equal(response.statusCode,500);
  const body=JSON.parse(response.body);
  assert.equal(typeof body.error,'string');assert(body.error.length>0);
  assert.equal(body.requestId,response.headers['x-request-id']);
  assert.equal(logs.length,1);
  assert.equal(logs[0].event,'request_failure');assert.equal(logs[0].code,'INTERNAL_ERROR');
  assert.equal(logs[0].route,'GET /api/fee-policy');assert.equal(logs[0].requestId,body.requestId);
  assert.equal(logs[0].errorName,'Error');assert.match(logs[0].detail,/<url>/);
  assert.doesNotMatch(response.body,/SYNTHETIC_INTERNAL_FAILURE|fixture\.invalid|do-not-log/);
  assert.doesNotMatch(JSON.stringify(logs),/fixture\.invalid|do-not-log|not-for-logs/);
});

test('a handled internal HTTP error does not poison later fail-closed reward shutdown',async()=>{
  const logs=[],handle=await failingHandler(logs),server=new EventEmitter(),signals=new EventEmitter();
  const shutdown=[];let drained=0,exitCode=null;
  server.close=done=>done();server.closeAllConnections=()=>{};
  installRewardShutdown({server,signals,handle,drain:async()=>{drained++;},exit:code=>{exitCode=code;},
    logger:{log:line=>shutdown.push(JSON.parse(line)),error:line=>shutdown.push(JSON.parse(line))}});
  const response=new Response(),finished=once(response,'finish');
  server.emit('request',request(),response);
  // The failed dependency is already a handled response; let handler tracking settle.
  await new Promise(setImmediate);
  signals.emit('SIGTERM');await new Promise(setImmediate);
  assert.equal(shutdown.find(row=>row.event==='reward_shutdown_failed'),undefined);
  assert.equal(drained,1);assert.equal(exitCode,0);
  assert(shutdown.some(row=>row.event==='reward_ledger_drained'&&row.signal==='SIGTERM'));
  await finished;assert.equal(response.statusCode,500);assert.equal(logs.length,1);
});

test('an unhandled HTTP handler rejection still refuses reward drain and clean exit',async()=>{
  const server=new EventEmitter(),signals=new EventEmitter(),shutdown=[];
  let drained=0,exitCode=null;
  server.close=done=>done();server.closeAllConnections=()=>{};
  installRewardShutdown({server,signals,handle:async(_req,res)=>{
    res.end('response completion cannot prove handler completion');
    throw new Error('SYNTHETIC_UNCONFIRMED_HANDLER');
  },drain:async()=>{drained++;},exit:code=>{exitCode=code;},
  logger:{log:line=>shutdown.push(JSON.parse(line)),error:line=>shutdown.push(JSON.parse(line))}});
  server.emit('request',{...request(),method:'POST'},new Response());
  await new Promise(setImmediate);signals.emit('SIGTERM');await new Promise(setImmediate);
  assert.deepEqual(shutdown.find(row=>row.event==='reward_shutdown_failed'),{
    event:'reward_shutdown_failed',signal:'SIGTERM',stage:'http-handlers',code:'DRAIN_UNCONFIRMED',
  });
  assert.equal(drained,0);assert.equal(exitCode,null);
  assert.equal(shutdown.some(row=>row.event==='reward_ledger_drained'),false);
});
