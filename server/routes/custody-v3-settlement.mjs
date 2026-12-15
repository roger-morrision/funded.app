// Private keeper entry point. This route is never a public POST and accepts
// only a managed mint or collection identity. The resident owns all financial work.
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {requireOwnedCustodyResidentClient} from '../custody-resident-client.mjs';
import {requireDevnetGenerationAdmission} from '../devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from '../devnet-generation-policy.mjs';
import {recordedSettlementPins} from '../custody-native-v3-settlement-adapter.mjs';
import {recordedPumpCollectionPins,pumpCollectionIntentHash} from '../custody-native-pump-collection-adapter.mjs';
import {custodyKeeperCandidates} from '../custody-keeper-candidates.mjs';
import {requireFundingFlags} from '../custody-standard-funding.mjs';
import {directAdapter,requireDirectFlags} from '../custody-standard-disbursement.mjs';
import {deriveMintAutomationV3} from '../../mint-automation-v3.js';
import {pausedFeeCollectionMints} from '../fee-collection-pause.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';

export function createCustodySettlementRoutes({store,generation,custodyClient,body,respond}){
  const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation,env=owned.context.env;
  const active=new Set();let stopped=false;
  function check(){
    assert(!stopped&&g.cluster==='devnet'&&validateDevnetGenerationCustodyAPISelection(env));
    generation.assertStoreBindings({store});requireOwnedCustodyResidentClient(custodyClient,{store,generation});
  }
  check();
  const current=async()=>{check();await generation.assertReleaseCurrent();check();};
  async function perform(fixed,retained,paused=false){
    const original=retained||await custodyClient.prepare(fixed);await current();
    if(paused||original.originalOnly){
      const recovered=await custodyClient.recoverPrepared({preparationId:original.preparationId});check();
      if(paused||recovered.status!=='prepared'||recovered.messageHash!==original.messageHash)return recovered;
      const next=await custodyClient.prepare(fixed);await current();
      if(next.originalOnly||next.preparationId===original.preparationId)return recovered;
      // The owned client verified the resident's append-only successor proof.
      return custodyClient.executePrepared({preparationId:next.preparationId});
    }
    return custodyClient.executePrepared({preparationId:original.preparationId});
  }
  async function dispatch(req,res,url){
    const collecting=url.pathname==='/api/keeper/collect';
    const funding=url.pathname==='/api/keeper/disburse-v3';
    const reply=(status,data)=>{res.setHeader('cache-control','no-store');respond(res,status,data);return true;};
    const pending=()=>reply(503,{status:'verification-pending',originalOnly:true,financialAdmission:false,
      error:funding?'Reward funding is pending verification. Check the original before retrying.':collecting?'Collection requires verification. Check the retained original before retrying.':'The original settlement requires recovery. Check its custody status before retrying.'});
    try{
      check();
      const secret=String(env.FUNDED_API_TOKEN||'').trim(),expected=Buffer.from('Bearer '+secret),token=Buffer.from(String(req.headers?.authorization||''));
      if(!secret||token.length!==expected.length||!timingSafeEqual(token,expected))return reply(401,{error:'Keeper API authorization is required.'});
      if(req.method==='GET'){
        if(url.search)return reply(400,{error:'Candidate queries accept no selectors.'});
        const result=await custodyKeeperCandidates({store,generation});check();return reply(200,result);
      }
      if(url.pathname==='/api/keeper/reconcile-v3-collection'){
        const input=await body(req);
        if(url.search||!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).sort().join('|')!=='mint|reservationId'
          ||typeof input.mint!=='string'||typeof input.reservationId!=='string'||!/^[a-f0-9]{64}$/.test(input.reservationId))
          return reply(400,{error:'An exact mint and preserved reservation are required.'});
        const {mint,reservationId}=input;
        await current();
        const intentHash=pumpCollectionIntentHash(recordedPumpCollectionPins(await store.read(),g,mint));
        const prior=await custodyClient.readHistory({reservationId});check();
        if(prior.family!=='reward'||prior.phase!=='collection'||prior.intentHash!==intentHash||!prior.originalArchived||!prior.transportState)
          return reply(409,{error:'The reservation does not match this collection.'});
        const result=await custodyClient.recover({reservationId});check();
        const row=(await store.read()).collections?.[result.signature];check();
        if(result.terminalOutcome!=='succeeded'||row?.signature!==result.signature||row?.status!=='collected'||row.mint!==mint
          ||row.custodyReservationId!==reservationId||row.slot!==result.terminalSlot||row.onchainVerified!==true)return pending();
        return reply(200,{status:'collected',scope:'per-mint-v3',onchainVerified:true,mint,signature:row.signature,
          collectionSignature:row.signature,collectedLamports:row.collectedLamports,slot:row.slot});
      }
      if(funding){
        const input=await body(req);
        if(url.search||!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).sort().join('|')!=='action|collectionSignature|mint'
          ||!Object.values(Object.getOwnPropertyDescriptors(input)).every(d=>typeof d.value==='string'&&d.enumerable))
          return reply(400,{error:'An exact mint, collection signature and reward action are required.'});
        const {mint,collectionSignature,action}=input;
        if(!['community-funding','holder-reward-funding','operations-payout'].includes(action))return reply(409,{error:'A supported automatic action is required.'});
        const operations=action==='operations-payout',category=operations?'operations':action==='community-funding'?'community':'holder-reward';
        try{if(operations)requireDirectFlags(env,category);else requireFundingFlags(env,category);}catch{return reply(503,{error:'Automatic funding for this category is not activated.'});}
        await current();
        const state=await store.read(),settled=state.v3Settlements?.[collectionSignature];
        try{assert(recordedSettlementPins(state,g,mint,collectionSignature).agencyRevision&&settled?.mint===mint&&settled.status==='finalized');}
        catch{return reply(409,{error:'A finalized protected Standard settlement is required.'});}
        const inputs={mint,collectionSignature,category};
        const run=async(kind,prior)=>{
          const result=await perform({kind,inputs},prior);
          check();return result;
        };
        const kind=operations?directAdapter:'v3-reward-funding-sol',setup='v3-mint-automation';
        const prior=await custodyClient.inspectPreparation({kind,inputs});check();
        if(!prior){
          const existing=await custodyClient.inspectPreparation({kind:setup,inputs});check();
          // This read only chooses the next phase. The private producer verifies
          // the full automation record and every destination before funding.
          if(existing||!await owned.context.connection.getAccountInfo(deriveMintAutomationV3(g.deployment.programId,mint),'finalized')){
            const initialized=await run(setup,existing);
            if(initialized.terminalOutcome==='failed')return reply(409,{status:'failed',originalOnly:true,initializationSignature:initialized.signature});
            if(!initialized.originalArchived||initialized.terminalOutcome!=='succeeded')return pending();
          }
        }
        const result=await run(kind,prior),event=result.fundingEvent;
        if(result.terminalOutcome==='failed')return reply(409,{status:'failed',originalOnly:true,signature:result.signature});
        if(operations){
          const row=(await store.read()).v3OperationsPayout?.[collectionSignature];check();
          if(!result.originalArchived||result.terminalOutcome!=='succeeded'||row?.status!=='finalized'||row.mint!==mint
            ||row.signature!==result.signature||row.slot!==result.terminalSlot||row.custodyReservationId!==result.reservationId
            ||row.recipient!==env.FUNDED_V3_OPERATIONS_RECIPIENT||row.amount!==settled.allocationPlan.protocol.operationsLamports)return pending();
          return reply(200,{status:'finalized',mint,collectionSignature,signature:row.signature,amount:row.amount,slot:row.slot});
        }
        const amount=category==='community'?settled.allocationPlan.protocol.communityLamports:settled.allocationPlan.creatorDirected.holderLamports;
        if(!result.originalArchived||result.terminalOutcome!=='succeeded'||event?.mint!==mint||event.kind!==category||event.signature!==result.signature
          ||event.amount!==amount||event.transactionSlot!==result.terminalSlot)return pending();
        return reply(200,{status:'finalized',mint,collectionSignature,signature:event.signature,amount:event.amount,slot:event.transactionSlot});
      }
      if(collecting){
        if(env.FUNDED_V3_COLLECTION_ENABLED!=='true')return reply(503,{error:'V3 collection is not activated.'});
        const input=await body(req);
        if(url.search||!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==1
          ||typeof Object.getOwnPropertyDescriptor(input,'mint')?.value!=='string')return reply(400,{error:'An exact mint is required.'});
        const {mint}=input;
        await current();
        const state=await store.read();
        let pins;
        try{pins=recordedPumpCollectionPins(state,g,mint);}
        catch{return reply(409,{error:'An eligible verified Standard V3 launch is required.'});}
        const fixed={kind:'pump-curve-sol-collection',inputs:{mint,settledLamports:pins.settledLamports}};
        const retained=await custodyClient.inspectPreparation(fixed);check();
        const paused=pausedFeeCollectionMints(env).has(mint);
        if(paused&&!retained)return reply(409,{status:'collection-paused',mint});
        const result=await perform(fixed,retained,paused);check();
        if(result.terminalOutcome==='failed')return reply(409,{status:'failed',originalOnly:true,collectionSignature:result.signature});
        if(!result.originalArchived||result.terminalOutcome!=='succeeded')return pending();
        const row=(await store.read()).collections?.[result.signature];check();
        if(row?.status!=='collected'||row.mint!==mint||row.signature!==result.signature
          ||row.custodyReservationId!==result.reservationId||row.slot!==result.terminalSlot)return pending();
        return reply(200,{status:'collected',scope:'per-mint-v3',onchainVerified:true,mint,signature:row.signature,collectionSignature:row.signature,collectedLamports:row.collectedLamports,slot:row.slot});
      }
      if(env.FUNDED_V3_SETTLEMENT_ENABLED!=='true'||env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED!=='true')
        return reply(503,{error:'Automatic V3 settlement is not activated.'});
      const input=await body(req);
      if(url.search||!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).sort().join('|')!=='collectionSignature|mint'
        ||typeof input.mint!=='string'||typeof input.collectionSignature!=='string')return reply(400,{error:'An exact mint and collection signature are required.'});
      const {mint,collectionSignature}=input;
      await current();
      const state=await store.read();
      try{recordedSettlementPins(state,g,mint,collectionSignature);}
      catch{return reply(409,{error:'A matching verified V3 launch and collection are required.'});}
      const fixed={kind:'v3-settlement-sol',inputs:{mint,collectionSignature}};
      const retained=await custodyClient.inspectPreparation(fixed);check();
      if(!retained&&Object.hasOwn(state.v3Settlements||{},collectionSignature))return pending();
      const result=await perform(fixed,retained);check();
      if(result.terminalOutcome==='failed')return reply(409,{status:'failed',originalOnly:true,settlementSignature:result.signature});
      if(!result.originalArchived||result.terminalOutcome!=='succeeded')return pending();
      const settled=(await store.read()).v3Settlements?.[collectionSignature];check();
      if(settled?.status!=='finalized'||settled.mint!==mint||settled.settlementSignature!==result.signature
        ||settled.custodyReservationId!==result.reservationId||settled.slot!==result.terminalSlot)return pending();
      return reply(200,{status:'finalized',mint,collectionSignature,settlementSignature:result.signature,slot:result.terminalSlot});
    }catch{return pending();}
  }
  return Object.freeze({
    handle(req,res,url){
      if(!(req.method==='GET'&&url.pathname==='/api/keeper/collection-candidates')
        &&!(req.method==='POST'&&['/api/keeper/settle-v3','/api/keeper/collect','/api/keeper/reconcile-v3-collection','/api/keeper/disburse-v3'].includes(url.pathname)))return false;
      const task=trackProcessOperation('custody-v3-settlement-route',()=>dispatch(req,res,url));active.add(task);
      void task.then(()=>active.delete(task),()=>active.delete(task));return task;
    },
    stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},
  });
}
