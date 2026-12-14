// Separate process entry. No local defaults, generic price signer, key loader,
// caller dependency constructor or signing permit is used by startup.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {initializeCustodyPriceRuntime} from '../server/custody-price-runtime.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
async function main(){
 const runtime=await initializeCustodyPriceRuntime({env:process.env});let server;
 try{
  const port=Number(process.env.FUNDED_PRICE_PEER_PORT||8791);assert(Number.isInteger(port)&&port>=1024&&port<=65535,'Exact private price peer port required.');server=createServer({requestTimeout:30000,headersTimeout:10000},(req,res)=>{void runtime.handle(req,res);});await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',resolve);});let closing=false;
  const shutdown=()=>{if(closing)return;closing=true;processLifecycle.sealRoots();const closed=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));void(async()=>{await processLifecycle.drain();await runtime.close();await closed;console.log(JSON.stringify({event:'custody_price_stopped',drained:true}));})().catch(()=>{process.exitCode=1;console.error(JSON.stringify({event:'custody_price_drain_unconfirmed',drained:false}));});};process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);console.log(JSON.stringify({event:'custody_price_listening',port,financialAdmission:false,signingAllowed:false,transportAllowed:false}));
 }catch{if(server?.listening)await new Promise(resolve=>server.close(resolve));await runtime.close().catch(()=>{});throw Error('Independent price entry unavailable.');}
}
main().catch(()=>{process.exitCode=1;console.error(JSON.stringify({event:'custody_price_start_failed',financialAdmission:false}));});
