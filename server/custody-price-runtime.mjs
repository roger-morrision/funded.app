// Fixed process composition: actual separate PRICE owner, fixed service only.
import assert from 'node:assert/strict';
import {initializeDevnetGenerationPriceResident} from './devnet-generation-price.mjs';
import {createCustodyPriceService} from './custody-price-service.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
export async function initializeCustodyPriceRuntime(options={}){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact PRICE runtime data required.');const fields=Object.getOwnPropertyDescriptors(options);assert(Reflect.ownKeys(fields).every(k=>k==='env'&&fields[k].enumerable&&Object.hasOwn(fields[k],'value')),'Exact PRICE runtime data fields required.');let resident,service;
 try{
  resident=await initializeDevnetGenerationPriceResident({env:fields.env?.value??process.env});service=await createCustodyPriceService({resident});let stopped=false,closed=false;const active=new Set();
  const handle=(req,res)=>{const pending=processLifecycle.runRoot({group:'http',name:'custody-price-http'},async()=>{assert(!stopped,'PRICE runtime stopped.');await service.handle(req,res);});active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending.catch(()=>{if(!res.headersSent){res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({error:'Independent price service unavailable.',financialAdmission:false}));}});};
  return Object.freeze({handle,publicDescriptor:()=>resident.publicDescriptor(),async close(){if(closed)return;stopped=true;service.stop();while(active.size)await Promise.allSettled([...active]);await service.drain();await resident.close();closed=true;}});
 }catch{if(service){service.stop();await service.drain().catch(()=>{});}if(resident)await resident.close().catch(()=>{});throw Object.assign(new Error('Actual independent price runtime bootstrap is unavailable.'),{status:503,code:'CUSTODY_PRICE_BOOTSTRAP_UNAVAILABLE'});}
}
