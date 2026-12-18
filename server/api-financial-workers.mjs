import {startOutflowAlerts} from './outflow-alert-runtime.mjs';
import {startCommunityClaimIndex,startV3HolderRewardWorker} from './background-maintenance.mjs';
import {startTradeFinancialWakeWorker} from './trade-financial-wakeup.mjs';
import {startFinancialFlowMonitor} from './financial-flow-monitor.mjs';
import {createCommunityDeliveryRuntime} from './community-delivery-runtime.mjs';
import {createDeveloperAutoRelease} from './developer-auto-release.mjs';
import {startXFundingReconciler} from './x-funding-reconciler.mjs';
import {startRecipientClaimReconciler} from './v3-recipient-claim-reconciler.mjs';
import {startV3PairedTokenWorker} from './v3-paired-token-worker.mjs';
import {selectPreparedTokenConversionRecovery} from './token-conversion-bootstrap.mjs';

// The public server currently supplies no private conversion runtime. An
// explicitly injected, reviewed recovery-only controller can be selected for
// manual pages; selection never starts its timer or opens a signing route.
export function selectMainnetTokenConversionRecovery(context){
  const runtime=context.preparedTokenConversionRuntime;
  if(runtime===undefined)return null;
  if(context.solanaCluster!=='mainnet-beta')throw Error('Private conversion recovery requires Mainnet context.');
  return selectPreparedTokenConversionRecovery(runtime);
}

function financialWorkerRole(env){
  if(env.FUNDED_API_ONLY!==undefined&&!['true','false'].includes(env.FUNDED_API_ONLY))
    throw new Error('FUNDED_API_ONLY must be explicitly true or false.');
  if(env.FUNDED_API_ONLY==='true')return{mode:'api-only',started:[]};
  return{mode:'api-and-workers',started:['community-index','holder-payouts','daily-bonuses']};
}

// An API-only acceptance instance retains all signed routes and readiness
// checks; the primary app remains the sole internal payout scheduler.
export function startApiFinancialWorkers({env=process.env,startCommunity,startHolder,startDailyBonus}) {
  const role=financialWorkerRole(env);
  if(role.mode==='api-and-workers'){startCommunity();startHolder();startDailyBonus();}
  return role;
}

export function startApiFinancialWorkerServices(context) {
  const controllers=[];
  const retain=(controller,required=false)=>{
    if(!controller&&!required)return controller;
    if(typeof controller?.stop!=='function'||typeof controller?.drain!=='function')
      throw new Error('Financial worker lifecycle is unavailable.');
    controllers.push(controller);
    return controller;
  };
  function stop(){
    let failed=false;
    for(const controller of controllers){
      try{controller.stop();}catch{failed=true;}
    }
    if(failed)throw new Error('Financial worker stop failed.');
  }
  async function drain(){
    const settled=await Promise.allSettled(controllers.map(async controller=>controller.drain()));
    if(settled.some(row=>row.status==='rejected'))throw new Error('Financial worker drain failed.');
  }
  const mainnet=context.solanaCluster==='mainnet-beta';
  const privateRecovery=selectMainnetTokenConversionRecovery(context);
  const result=mainnet?{mode:'mainnet-read-only',started:[]}:financialWorkerRole(context.env??process.env);
  if(result.mode==='api-and-workers'&&typeof context.dailyBonusRuntime?.start!=='function')
    throw new Error('Daily bonus worker startup is unavailable.');
  try{
    const referrals=retain(context.appTradeReferrals);
    const daily=retain(context.dailyBonusRuntime);
    referrals?.start();
    // Outflow alerts watch treasuries on every network, including Mainnet.
    const outflow=startOutflowAlerts(context);
    if(outflow!==false)retain(outflow,true);
    if(result.mode==='api-and-workers'){
      retain(startCommunityClaimIndex(context));
      const holder=retain(startV3HolderRewardWorker(context));
      daily.start();
      if(context.solanaCluster==='devnet'){
        const delivery=retain(createCommunityDeliveryRuntime(context));
        delivery.start();
        if(delivery.enabled)result.started.push('community-auto-delivery');
        const developerRelease=retain(createDeveloperAutoRelease(context));
        developerRelease.start();
        if(developerRelease.enabled)result.started.push('developer-auto-release');
        if(retain(startXFundingReconciler(context)))result.started.push('x-funding-reconciler');
        if(retain(startRecipientClaimReconciler(context)))result.started.push('recipient-claim-reconciler');
        if(retain(startV3PairedTokenWorker(context)))result.started.push('paired-token-fees');
        retain(startTradeFinancialWakeWorker({store:context.automaticRewardStore,
          run:async()=>{await holder?.tick?.();await daily.tick();}}));
        if(context.store)retain(startFinancialFlowMonitor(context));
      }
    }
    if(!mainnet)(context.logger||console).log(JSON.stringify({event:'api-financial-worker-role',mode:result.mode,started:result.started}));
  }catch(error){
    try{stop();}catch{}
    throw error;
  }
  Object.defineProperties(result,{stop:{value:stop},drain:{value:drain}});
  if(privateRecovery)Object.defineProperty(result,'privateRecoveryWorker',{value:privateRecovery});
  return result;
}
