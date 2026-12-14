import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {connect} from 'node:net';
import {EventEmitter} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireDevnetResetPreview} from '../server/devnet-reset-preview.mjs';
import {startAppListener} from '../server/listener.mjs';
import {startApplicationServices} from '../server/application-services.mjs';
import {createServiceStatusRoutes} from '../server/routes/service-status.mjs';
import {createV3LaunchConfig} from '../server/v3-launch-config.mjs';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
import {CONFIGURED_DEVNET_PROGRAM} from '../configured-devnet-program.js';

const env={FUNDED_DEVNET_RESET_PREVIEW:'true',SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_API_ONLY:'true'};
const forbidden=()=>assert.fail('Preview reached a financial dependency.');
const idle={stop(){},async drain(){}};
const close=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
const http=(server,path,method='GET')=>new Promise((resolve,reject)=>{
 const req=request({host:'127.0.0.1',port:server.address().port,path,method,headers:{authorization:'Bearer irrelevant','x-live-hub':'1'}},res=>{
  let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,body:body?JSON.parse(body):null}));
 });req.on('error',reject);req.end();
});
async function listener(t,options={}){
 let calls=0;
 const signals=new EventEmitter(),server=await startAppListener({standalone:true,port:0,host:'127.0.0.1',solanaRpcUrl:'http://127.0.0.1:1',
  env:{...env,FUNDED_LIVE_DATA:'true'},signals,lifecycle:createProcessLifecycle(),
  handle:(_req,res)=>{calls++;res.writeHead(200,{'content-type':'application/json'});res.end('{"ordinaryRead":true}');},...options});
 t.after(()=>close(server));return{server,get calls(){return calls;}};
}
function raw(server,wire){return new Promise((resolve,reject)=>{
 const socket=connect(server.address().port,'127.0.0.1');let text='';
 socket.setTimeout(2000,()=>socket.destroy(Error('Preview socket was not refused.')));
 socket.on('connect',()=>socket.write(wire));socket.on('data',b=>text+=b);socket.on('end',()=>resolve(text));socket.on('error',reject);
});}

test('reset preview requires explicit Devnet server browser and API-only identities and leaves default Mainnet unchanged',()=>{
 assert.equal(requireDevnetResetPreview(env),true);
 for(const change of [{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{SOLANA_CLUSTER:undefined},{VITE_SOLANA_CLUSTER:undefined},{FUNDED_API_ONLY:'false'},{FUNDED_API_ONLY:undefined},{FUNDED_DEVNET_RESET_PREVIEW:'yes'}])
  assert.throws(()=>requireDevnetResetPreview({...env,...change}),/preview|Devnet|devnet|API_ONLY/);
 assert.equal(requireDevnetResetPreview({SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta'}),false);
});

test('preview refuses local custody files secrets and remote signer handles before startup',()=>{
 for(const name of ['SOLANA_KEEPER_SECRET_KEY','FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH','SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE','FUNDED_ADMIN_OPERATIONS_SIGNER','FUNDED_SIGNER_URL','FUNDED_SIGNER_KEYS','FUNDED_SIGNER_TOKEN_FILE',
  'FUNDED_DEVNET_BUYBACK_PRICE_SIGNER','FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_URL','FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_TOKEN_FILE','PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_TOKEN_FILE'])
  assert.throws(()=>requireDevnetResetPreview({...env,[name]:'forbidden-test-reference'}),/sign|custody|key/i,name);
 assert.equal(requireDevnetResetPreview({...env,FUNDED_ADMIN_JWT_SECRET:'synthetic-auth-secret',FUNDED_REFERRAL_AUTH_SECRET:'synthetic-referral-hmac'}),true);
});

test('actual HTTP listener refuses every mutating method before the ordinary app handler',async t=>{
 const f=await listener(t);
 for(const path of ['/','/api/launches','/api/solana/rpc','/api/unknown?method=GET'])for(const method of ['POST','PUT','PATCH','DELETE','OPTIONS','TRACE']){
  const reply=await http(f.server,path,method);assert.equal(reply.status,503,method+' '+path);assert.equal(reply.body.resetPreview,true);
 }
 assert.equal(f.calls,0);
 for(const method of ['GET','HEAD'])assert.equal((await http(f.server,'/api/launches',method)).status,200);
 assert.equal(f.calls,2);
});

test('preview GET scope blocks auth mobile-wallet and financial action surfaces including encoded paths',async t=>{
 const f=await listener(t);
 for(const path of ['/api/mobile-wallet/sign/123','/api/mobile-wallet/callback/123','/api/x/oauth/callback?code=x','/api/auth/admin','/api/admin/vaults','/api/dev-wallet/status','/api/solana/ws','/api/keeper/settle-v3','/api/trade-referrals/quote','/api/tokens/AAA/v3-x-claim/source/execute','/api/%6dobile-wallet/sign/123','/api/mobile-wallet%2fsign/123','/api/%256dobile-wallet/sign/123','/api/%zz'])
  assert.equal((await http(f.server,path)).status,503,path);
 assert.equal(f.calls,0);assert.equal((await http(f.server,'/api/tokens/AAA/overview?tab=chart')).status,200);
});

test('preview refuses Upgrade and CONNECT sockets without installing financial WebSocket forwarding',async t=>{
 const f=await listener(t);
 for(const path of ['/api/solana/ws','/api/live','/anything']){
  const response=await raw(f.server,`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: http://localhost\r\n\r\n`);
  assert.match(response,/^HTTP\/1.1 503/);
 }
 assert.match(await raw(f.server,'CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid\r\n\r\n'),/^HTTP\/1.1 503/);assert.equal(f.calls,0);
});

test('preview status readiness health and keeper projections stay financially unavailable without probes or signer getters',async()=>{
 const status=createServiceStatusRoutes({env,solanaCluster:'devnet',respond:(res,code,body)=>Object.assign(res,{code,body}),
  store:new Proxy({},{get:forbidden}),automaticRewardStore:new Proxy({},{get:forbidden}),keeperKeypair:forbidden,v3RouterConfig:forbidden,launchPolicyConfig:forbidden,readSolUsdQuote:forbidden});
 try{
  for(const [path,name] of [['/api/status','handleServiceStatus'],['/api/health','handleServiceStatus'],['/api/readiness','handleOperationsStatus'],['/api/keeper/status','handleKeeperStatus']]){
   const res={};assert.equal(await status[name]({method:'GET'},res,new URL(path,'http://localhost')),true);
   assert.equal(res.body.resetPreview,true);assert.equal(res.body.ready,false);assert.equal(res.body.financialAdmission,false);
   assert.notEqual(res.body.settlementVerified,true);
  }
 }finally{status.stop();await status.drain();}
});

test('preview launch config returns no signing capability without consulting custody or RPC',async()=>{
 const read=createV3LaunchConfig({env,solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1:1',v3AuthorityKeypair:forbidden,store:new Proxy({},{get:forbidden}),automaticRewardStore:new Proxy({},{get:forbidden}),connectionFactory:forbidden});
 const result=await read();assert.equal(result.resetPreview,true);assert.equal(result.ready,false);assert.equal(result.financialAdmission,false);assert.notEqual(result.atomicLaunchV1?.enabled,true);
});

test('preview application startup skips financial and email services while retaining owned listener shutdown',async t=>{
 const server=await startApplicationServices({env:{...env,FUNDED_LIVE_DATA:'false'},port:0,host:'127.0.0.1',solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1:1',
  store:{read:async()=>({}),close:async()=>{}},handle:(_req,res)=>res.end('{}'),signals:new EventEmitter(),
  market:idle,status:idle,discovery:idle,tokenCache:idle,productMetrics:idle,
  appTradeReferrals:{...idle,start:forbidden},dailyBonusRuntime:{...idle,start:forbidden},v3AuthorityKeypair:forbidden,
 });t.after(()=>close(server));assert.equal((await http(server,'/api/launches')).status,200);
});

async function isolatedEnvironment(t){
 const base=await realpath(tmpdir()),directory=await mkdtemp(join(base,'funded-reset-preview-'));
 t.after(async()=>{const path=await realpath(directory);assert(path.startsWith(base+sep)&&path===resolve(directory));await rm(path,{recursive:true,force:true});});
 const clean=Object.fromEntries(['PATH','Path','SYSTEMROOT','SystemRoot','TEMP','TMP','HOME','USERPROFILE'].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]]));
 return{directory,env:{...clean,...env,NODE_ENV:'test',FUNDED_SKIP_LOCAL_ENV:'true',FUNDED_STORE_PATH:join(directory,'store.json'),AUTOMATIC_REWARD_STORE_PATH:join(directory,'rewards.json'),
  SOLANA_RPC_URL:'http://127.0.0.1:1',HOST:'127.0.0.1',PORT:'0',FUNDED_ADMIN_JWT_SECRET:'synthetic-preview-auth-secret-at-least-32-characters',FUNDED_BUILD_ID:'synthetic-preview-build',
  FUNDED_V3_FEE_ROUTER_PROGRAM_ID:CONFIGURED_DEVNET_PROGRAM.programId,FUNDED_V3_PROGRAM_DATA_SHA256:CONFIGURED_DEVNET_PROGRAM.programDataSha256,
  FUNDED_V3_LAUNCH_ENABLED:'true',FUNDED_V3_COLLECTION_ENABLED:'true',FUNDED_V3_SETTLEMENT_ENABLED:'true',FUNDED_V3_HOLDER_WORKER_ENABLED:'true',
  FUNDED_V3_BUYBACK_ENABLED:'true',FUNDED_DAILY_BONUS_PAYOUT_ENABLED:'true',FUNDED_OUTFLOW_ALERTS_ENABLED:'true',FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true'}};
}
const entrypoint=fileURLToPath(new URL('../server/index.mjs',import.meta.url));
test('actual API startup rejects Mainnet preview or signer-file configuration before creating any store',async t=>{
 const f=await isolatedEnvironment(t);
 // A directory is deliberately unusable as a secret file: reaching the eager
 // file loader would fail with a filesystem error, not the preview refusal.
 for(const change of [{SOLANA_CLUSTER:'mainnet-beta',VITE_SOLANA_CLUSTER:'mainnet-beta'},...['FUNDED_SIGNER_TOKEN_FILE','FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_TOKEN_FILE','PRICE_SIGNER_KEY_FILE','PRICE_SIGNER_TOKEN_FILE'].map(name=>({[name]:f.directory}))]){
  const result=spawnSync(process.execPath,[entrypoint],{cwd:f.directory,env:{...f.env,FUNDED_SKIP_LOCAL_ENV:'false',...change},encoding:'utf8',timeout:10000});
  assert.notEqual(result.status,0);assert.match(result.stderr,/reset preview/);assert.deepEqual(await readdir(f.directory),[]);
 }
});

test('actual isolated API serves ordinary reads and honest preview projections while all mutations remain closed',async t=>{
 const f=await isolatedEnvironment(t),child=spawn(process.execPath,[entrypoint],{cwd:f.directory,env:f.env,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 const exited=new Promise((resolve,reject)=>{child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',reject);});
 t.after(async()=>{if(child.exitCode===null){child.kill('SIGTERM');await exited;}});
 let port;
 for(let i=0;i<200;i++){
  port=/app listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(port)break;
  if(child.exitCode!==null)assert.fail('Preview startup failed: '+stderr);
  await new Promise(resolve=>setTimeout(resolve,25));
 }
 assert(port,'Preview did not listen: '+stderr);
 const server={address:()=>({port:Number(port)})};
 for(const path of ['/api/status','/api/health','/api/readiness','/api/v3-launch-config']){
  const result=await http(server,path);assert.equal(result.status,path==='/api/readiness'?503:200);
  assert.equal(result.body.resetPreview,true);assert.equal(result.body.ready,false);assert.equal(result.body.financialAdmission,false);
 }
 assert.equal((await http(server,'/api/state')).status,200);
 assert.equal((await http(server,'/api/launches','POST')).status,503);
 assert.equal((await http(server,'/api/solana/rpc','POST')).status,503);
 assert.equal((await http(server,'/api/mobile-wallet/sign-request/'+'a'.repeat(48))).status,503);
 assert.doesNotMatch(stdout,/api-financial-worker-role/);assert.doesNotMatch(stderr,/live_account_feed_unavailable/);
 child.kill('SIGTERM');const result=await exited;
 if(process.platform==='win32')assert.equal(result.signal,'SIGTERM');else assert.equal(result.code,0);
});
