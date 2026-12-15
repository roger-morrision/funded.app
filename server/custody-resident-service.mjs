// Dedicated Devnet entry point. The API process never initializes this writer.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {initializeCustodyResidentRuntime} from './custody-resident-bootstrap.mjs';
import {timingSafeEqual} from 'node:crypto';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {createPrivateCommunityWorker} from './custody-community-runtime.mjs';
import {createPrivateDeveloperWorker} from './custody-developer-worker.mjs';
import {createPrivateTradeReferralBackfill} from './custody-trade-referral-scans.mjs';
import {handlePrivateTradeReferral} from './custody-trade-referrals.mjs';
import {createStandardLaunchIntake} from './custody-launch-intake.mjs';
import {standardLaunchActions} from './custody-launch-client.mjs';
import {promotionLaunchActions} from './custody-launch-promotion-client.mjs';
import {createCustodyPromotionLaunchIntake} from './custody-launch-promotion-intake.mjs';
import {readJsonBody} from './request-body.mjs';
import {createCustodyPreparedExecution} from './custody-prepared-execution.mjs';
import {createWalletReferralResidentHttp} from './wallet-referral-http.mjs';
import {processLifecycle} from './process-lifecycle.mjs';

export async function createCustodyResidentService(options){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact resident service input required.');
 const fields=Object.getOwnPropertyDescriptors(options);assert(Reflect.ownKeys(fields).length===1&&fields.custodyResident?.enumerable&&'value' in fields.custodyResident,'Exact resident service fields required.');
 const custodyResident=fields.custodyResident.value;requireDevnetGenerationCustodyResident(custodyResident);
 const execution=await createCustodyPreparedExecution({custodyResident}),identity=createWalletReferralResidentHttp({custodyResident});
 const {env}=requireDevnetGenerationAdmission(requireDevnetGenerationCustodyResident(custodyResident).generation).context;
 const backfill=createPrivateTradeReferralBackfill(custodyResident);
 const community=createPrivateCommunityWorker({custodyResident,execution});
 const developer=createPrivateDeveloperWorker({custodyResident,execution});
 let launch,promotion,stopped=false;const active=new Set();
 async function handleCapture(req,res){
  if(req.url!=='/custody/community-capture')return false;
  const supplied=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+readCustodyResidentToken(env));
  if(req.method!=='POST'||supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){
   res.writeHead(401,{'cache-control':'no-store'});res.end();return true;
  }
  const input=await readJsonBody(req,{maxBytes:1024,timeoutMs:10000});
  const value=await community.capture(input);
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;
 }
 async function handleLaunch(req,res){
  const prefix='/custody/standard-launch/';
  if(!req.url?.startsWith(prefix))return false;
  const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;};
  const action=req.url.slice(prefix.length);
  if(req.method!=='POST'||![...standardLaunchActions,'metadata','metadata-lease','config'].includes(action))return send(404,{error:'Not found.'});
  const supplied=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+readCustodyResidentToken(env));
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return send(401,{error:'Unauthorized.'});
  const input=await readJsonBody(req,{maxBytes:action==='metadata'?2100000:32768,timeoutMs:10000});
  launch??=createStandardLaunchIntake({custodyResident});
  return send(200,await launch.request(action,input));
 }
 async function handlePromotion(req,res){
  const prefix='/custody/promotion-launch/';if(!req.url?.startsWith(prefix))return false;
  const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;};
  // Absent/false stays dormant before optional policy, credentials or repos.
  if(env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED!=='true')return send(404,{error:'Not found.'});
  const action=req.url.slice(prefix.length);if(req.method!=='POST'||!promotionLaunchActions.includes(action))return send(404,{error:'Not found.'});
  const supplied=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+readCustodyResidentToken(env));
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return send(401,{error:'Unauthorized.'});
  const input=await readJsonBody(req,{maxBytes:32768,timeoutMs:10000});promotion??=createCustodyPromotionLaunchIntake({custodyResident});
  return send(200,await promotion.request(action,input));
 }
 const handle=(req,res)=>{
  const operation=processLifecycle.runRoot({group:'http',name:'custody-resident-http'},async()=>{
   assert(!stopped,'Custody resident service stopped.');
   if(!await identity.handle(req,res)&&!await handlePrivateTradeReferral(req,res,custodyResident)&&!await handleCapture(req,res)&&!await handleLaunch(req,res)&&!await handlePromotion(req,res))await execution.handle(req,res);
  });
  active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));
  return operation.catch(()=>{if(!res.headersSent){res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({error:'Private resident service is unavailable.',financialAdmission:false}));}});
 };
 return Object.freeze({handle,start(){backfill.start();developer.start();community.start();},stop(){stopped=true;community.stop();developer.stop();backfill.stop();launch?.stop();promotion?.stop();identity.stop();execution.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([community.drain(),developer.drain(),backfill.drain(),launch?.drain(),promotion?.drain(),identity.drain(),execution.drain()]);}});
}

async function main(){
 const runtime=await initializeCustodyResidentRuntime({env:process.env});let service,server;
 try{
  service=await createCustodyResidentService({custodyResident:runtime.custodyResident});
  const port=Number(process.env.FUNDED_SIGNER_PORT||8790);assert(Number.isInteger(port)&&port>=1024&&port<=65535,'Invalid private resident port.');
  server=createServer({requestTimeout:30000,headersTimeout:10000},(req,res)=>{void service.handle(req,res);});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',resolve);});
  service.start();
  let closing=false;
  const shutdown=()=>{
   if(closing)return;closing=true;processLifecycle.sealRoots();
   const closed=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
   void (async()=>{
    await processLifecycle.drain();service.stop();await service.drain();await closed;
    await runtime.close();
    console.log(JSON.stringify({event:'custody_resident_stopped',drained:true}));
   })().catch(()=>{process.exitCode=1;console.error(JSON.stringify({event:'custody_resident_drain_unconfirmed',drained:false}));});
  };
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
  console.log(JSON.stringify({event:'custody_resident_listening',port,financialAdmission:false,signingAllowed:false,transportAllowed:false}));
 }catch(error){
  if(service){service.stop();await service.drain().catch(()=>{});}if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await runtime.close().catch(()=>{});throw error;
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{process.exitCode=1;console.error(JSON.stringify({event:'custody_resident_start_failed'}));});
