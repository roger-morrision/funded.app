// Only the actual primary resident requests a peer contribution. Private SQL
// proves retention; no HTTP response can supply a signature or signing grant.
import assert from 'node:assert/strict';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {createCustodyReservationJournal} from './custody-reservation-journal.mjs';
import {readCustodyPricePeerToken} from './custody-price-peer-token.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
function data(value,keys){assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact price peer data required.');const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')),'Exact price peer fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));}
const pending=()=>Object.assign(new Error('The exact independent price contribution requires original-only recovery.'),{status:503,code:'CUSTODY_PRICE_PEER_PENDING',originalOnly:true});
export function createCustodyPricePeerClient(options){
 const {custodyResident}=data(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy}=actual,env=requireDevnetGenerationAdmission(generation).context.env;
 const journal=createCustodyReservationJournal({store,generation}),g=policy.generation,active=new Set();let stopped=false;
 const check=()=>{assert(!stopped,'Price peer client stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);generation.assertStoreBindings({store});};
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const run=work=>{const operation=trackProcessOperation('custody-price-peer-client',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function request(value,recovery){
  const input=data(value,['reservationId','signerPublicKey']);assert(typeof input.reservationId==='string'&&/^[a-f0-9]{64}$/.test(input.reservationId)&&typeof input.signerPublicKey==='string');
  const scope={genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:input.reservationId};
  const read=async()=>{const row=await journal.readOriginal(scope);check();assert(row?.quote.activeGeneration&&row.request.generationId===g.generationId&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&row.request.adapter.kind==='agency-buyback-v1'&&row.quote.nativeSource.priceSigner===input.signerPublicKey&&row.quote.policy.agencyPriceBudget.priceSigner===input.signerPublicKey&&row.requiredSigners.includes(input.signerPublicKey),'Actual private agency price signer reservation required.');return row;};
  const retained=row=>row.contributions?.some(c=>c.publicKey===input.signerPublicKey);
  await current();let row=await read();if(retained(row))return;
  const method=recovery||row.signerInvocations?.some(i=>i.publicKey===input.signerPublicKey)?'recover':'sign';
  try{
   const target=new URL(env.FUNDED_PRICE_PEER_URL||'');assert(['http:','https:'].includes(target.protocol)&&target.pathname==='/'&&!target.username&&!target.password&&!target.search&&!target.hash,'Pinned independent price endpoint required.');const token=readCustodyPricePeerToken(env);await current();
   const response=await fetch(new URL('/price/contributions/'+method,target),{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,...input})});
   await response.body?.cancel();await current();row=await read();if(!retained(row))throw pending();
  }catch{throw pending();}
 }
 return Object.freeze({ensureContribution:value=>run(()=>request(value,false)),recoverContribution:value=>run(()=>request(value,true)),stop(){stopped=true;journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await journal.drain();}});
}
