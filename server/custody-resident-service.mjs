// Dedicated Devnet entry point. The API process never initializes this writer.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {initializeCustodyResidentRuntime} from './custody-resident-bootstrap.mjs';
import {createCustodyPreparedExecution} from './custody-prepared-execution.mjs';
import {createWalletReferralResidentHttp} from './wallet-referral-http.mjs';
import {processLifecycle} from './process-lifecycle.mjs';

export async function createCustodyResidentService(options){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact resident service input required.');
 const fields=Object.getOwnPropertyDescriptors(options);assert(Reflect.ownKeys(fields).length===1&&fields.custodyResident?.enumerable&&'value' in fields.custodyResident,'Exact resident service fields required.');
 const custodyResident=fields.custodyResident.value;requireDevnetGenerationCustodyResident(custodyResident);
 const execution=await createCustodyPreparedExecution({custodyResident}),identity=createWalletReferralResidentHttp({custodyResident});
 let stopped=false;const active=new Set();
 const handle=(req,res)=>{
  const operation=processLifecycle.runRoot({group:'http',name:'custody-resident-http'},async()=>{
   assert(!stopped,'Custody resident service stopped.');
   if(!await identity.handle(req,res))await execution.handle(req,res);
  });
  active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));
  return operation.catch(()=>{if(!res.headersSent){res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({error:'Private resident service is unavailable.',financialAdmission:false}));}});
 };
 return Object.freeze({handle,stop(){stopped=true;identity.stop();execution.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await Promise.all([identity.drain(),execution.drain()]);}});
}

async function main(){
 const runtime=await initializeCustodyResidentRuntime({env:process.env});let service,server;
 try{
  service=await createCustodyResidentService({custodyResident:runtime.custodyResident});
  const port=Number(process.env.FUNDED_SIGNER_PORT||8790);assert(Number.isInteger(port)&&port>=1024&&port<=65535,'Invalid private resident port.');
  server=createServer({requestTimeout:30000,headersTimeout:10000},(req,res)=>{void service.handle(req,res);});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',resolve);});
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
