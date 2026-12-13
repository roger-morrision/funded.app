import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
import bs58 from 'bs58';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {processLifecycle} from '../../server/process-lifecycle.mjs';
import {createWorkerLifecycle} from '../../server/worker-lifecycle.mjs';
import {ownProcessStore,observePostgresDurability} from '../../server/process-store-ownership.mjs';
import {createAutomaticRewardFileRepository,drainAutomaticRewardTransactions} from '../../server/automatic-reward-file-repository.mjs';
import {createClaimJobs} from '../../server/v3-claim-jobs.mjs';
import {submitCreatorSettlement} from '../../server/creator-settlement-transaction.mjs';
import {installRewardShutdown} from '../../server/reward-shutdown.mjs';

// Isolated test process: no inherited credentials, external RPC, production
// storage, or actual value. IPC releases only synthetic test-owned promises.
const gates=Object.fromEntries(['worker','heartbeat','pg-finalizer','send','http'].map(name=>[name,Promise.withResolvers()]));
const events=[];let sends=0,storeClosed=false;
const mode=process.argv[3]||'success';
const emit=(event,extra={})=>{events.push(event);process.send?.({event,...extra});};
const client={async query(sql){
  if(sql==='COMMIT'){await gates['pg-finalizer'].promise;emit('pg-finalizer');}
  return{command:sql};
},release(){emit('pg-release');}};
const pool=observePostgresDurability({async connect(){return client;},async end(){emit('pg-pool-end');}});
const store=ownProcessStore({async update(work){
  const connection=await pool.connect();
  try{await connection.query('BEGIN');await gates.worker.promise;await work();await connection.query('COMMIT');}
  catch(error){await connection.query('ROLLBACK');throw error;}finally{connection.release();}
},async close(){await pool.end();storeClosed=true;emit('pg-close');}});
const worker=createWorkerLifecycle({name:'fixture-worker'}),heartbeat=createWorkerLifecycle({name:'fixture-heartbeat'});
void worker.run(async()=>{emit('worker-started');await store.update(()=>{});if(mode==='worker-failure')throw Error('synthetic worker failure');}).catch(()=>{});
void heartbeat.run(async()=>{emit('heartbeat-started');await gates.heartbeat.promise;emit('heartbeat-done');}).catch(()=>{});
const authority=Keypair.generate(),recipient=Keypair.generate().publicKey;
const transaction=new Transaction({feePayer:authority.publicKey,recentBlockhash:String(recipient)}).add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:recipient,lamports:1}));
transaction.sign(authority);
const wire=transaction.serialize(),signature=bs58.encode(transaction.signature);
const repository=createAutomaticRewardFileRepository(join(process.argv[2],'ledger.json'));
await repository.transaction(state=>{state.fixtureOriginal={wire:wire.toString('base64'),signature,status:'pending'};});
if(mode==='durability-failure'){
  const faultPath=join(process.argv[2],'fault-ledger');
  await createAutomaticRewardFileRepository(faultPath).transaction(async()=>{await mkdir(faultPath);}).catch(()=>{});
}
const jobs=createClaimJobs({waitMs:1,keepMs:1000}),server=createServer();
const sockets=new WebSocketServer({noServer:true});
server.on('upgrade',(req,socket,head)=>{socket.once('close',()=>emit('upgraded-socket-closed'));sockets.handleUpgrade(req,socket,head,client=>sockets.emit('connection',client,req));});
installRewardShutdown({server,lifecycle:processLifecycle,handle:async(req,res)=>{
  if(req.url==='/hold-http'){emit('http-held');await gates.http.promise;res.end('held');return;}
  if(req.url==='/reject'){res.writeHead(500);res.end('rejected');throw Error('synthetic genuine handler rejection');}
  if(req.url==='/late'){emit('late-handler-admitted');res.end('late');return;}
  await jobs({key:'original',res,respond:(response,status,data)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(data));},start:async()=>{
    try{await submitCreatorSettlement({connection:{isBlockhashValid:async()=>({value:true}),sendRawTransaction:async bytes=>{
      assert.deepEqual(Buffer.from(bytes),wire);assert.equal((await repository.read()).fixtureOriginal.signature,signature);
      sends++;emit('send-started');await gates.send.promise;emit('send-completed');return signature;
    }},transaction,authority,waitForFinalization:false,timeoutMs:5});}catch(error){assert.equal(error.code,'V3_CLAIM_PENDING');}
  }});
},participants:{stop(){worker.stop();heartbeat.stop();emit('scheduling-stopped');},async drain(){await Promise.all([worker.drain(),heartbeat.drain()]);},async close(){await store.close();}},
drain:async()=>{await drainAutomaticRewardTransactions();const saved=(await repository.read()).fixtureOriginal;assert.equal(saved.wire,wire.toString('base64'));assert.equal(saved.signature,signature);assert.equal(saved.status,'pending');assert.equal(sends,1);emit('file-drained');},
logger:{log:line=>emit(JSON.parse(line).event),error:line=>emit(JSON.parse(line).event)},exit:code=>{assert.equal(storeClosed,true);emit('clean-exit',{code,sends,events});process.disconnect?.();process.exit(code);}});
process.on('message',message=>{
  if(message.release)gates[message.release].resolve();
  if(message.signal)process.emit(message.signal);
  if(message.snapshot)emit(message.snapshot,{events:[...events],active:processLifecycle.stats().active,sends,storeClosed});
});
server.listen(0,'127.0.0.1');await once(server,'listening');emit('listening',{port:server.address().port,signalMode:process.platform==='win32'?'ipc-emulated':'native'});
