import {Connection} from '@solana/web3.js';
import {startShareVisitCleanup} from './background-maintenance.mjs';
import {startApiFinancialWorkerServices} from './api-financial-workers.mjs';
import {createLaunchPostEmailWorker} from './launch-post-email.mjs';
import {createMigrationPostEmailWatcher} from './migration-post-email.mjs';
import {configuredQaSourceFenceShutdown} from './devnet-qa-source-actors-v4.mjs';
import {startAppListener} from './listener.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
import {drainAutomaticRewardTransactions} from './automatic-reward-store.mjs';
import {createStartupSignalFence,processStartupSignalFence,STARTUP_ADMISSION_GROUPS} from './process-startup.mjs';
import {requireDevnetResetPreview,devnetResetPreviewIdle} from './devnet-reset-preview.mjs';
import assert from 'node:assert/strict';
import {assertDevnetGenerationRuntimeMode,assertDevnetGenerationEffectiveConfig} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {originalProcessStore} from './process-store-ownership.mjs';
import {requirePostgresStoreIsolation} from './postgres-store.mjs';

async function rollbackStartup(services,store,listenerDrain){
  const controllers=Object.values(services).filter(Boolean);
  processLifecycle.sealRoots(STARTUP_ADMISSION_GROUPS);
  for(const controller of controllers){
    try{controller.stop();}catch{}
  }
  // A stop may throw after stopping. Still join every controller and the
  // process census, including detached work with no controller of its own.
  const work=await Promise.allSettled([
    listenerDrain,
    processLifecycle.drain(STARTUP_ADMISSION_GROUPS),
  ]);
  processLifecycle.sealRoots(['claim']);
  const claims=await Promise.allSettled([processLifecycle.drain('claim')]);
  const owners=await Promise.allSettled(controllers.map(async controller=>controller.drain()));
  const ledger=await Promise.allSettled([drainAutomaticRewardTransactions()]);
  processLifecycle.sealRoots(['operation']);
  const operations=await Promise.allSettled([processLifecycle.drain('operation'),Promise.resolve().then(()=>store?.drain?.())]);
  if([...work,...claims,...owners,...ledger,...operations].some(result=>result.status==='rejected'))return false;
  const closures=await Promise.allSettled([...controllers.map(async controller=>controller.close?.()),Promise.resolve().then(()=>store?.close())]);
  return closures.every(result=>result.status==='fulfilled');
}

export async function startApplicationServices(context){
  const env=context.env??process.env,custodyAPI=assertDevnetGenerationRuntimeMode({env})==='custody-api';
  if(custodyAPI){const actual=requireDevnetGenerationAdmission(context.generationAdmission);assertDevnetGenerationEffectiveConfig(actual.policy,env);assert(!actual.context.residentBootstrap&&!actual.context.custodyBootstrap&&!actual.context.priceBootstrap,'Actual app generation required for custody API services.');assert(originalProcessStore(context.store)===originalProcessStore(actual.store)&&requirePostgresStoreIsolation(context.store).component==='app','Custody API requires its actual isolated app reader.');await context.generationAdmission.assertReleaseCurrent();}
  const resetPreview=requireDevnetResetPreview(context.env??process.env);
  const {store,solanaRpcUrl,solanaCluster,signals=process,exit=code=>process.exit(code)}=context;
  const startupSignals=signals===process?processStartupSignalFence:createStartupSignalFence(signals);
  const shutdownServices={
    market:context.market,status:context.status,discovery:context.discovery,tokenCache:context.tokenCache,
    productMetrics:context.productMetrics,qaSourceFence:configuredQaSourceFenceShutdown,
    ...(context.walletReferralClient?{walletReferralClient:context.walletReferralClient}:{}),
    ...(context.custodyClient?{custodyClient:context.custodyClient}:{}),
    ...(context.mainnetLaunch?{mainnetLaunch:context.mainnetLaunch}:{}),
  };
  let rollback;
  const onStartupFailure=listenerDrain=>rollback??=rollbackStartup(shutdownServices,store,listenerDrain).then(confirmed=>{
    if(confirmed)startupSignals.release();
    return confirmed;
  });
  try{
    if(!startupSignals.signal)await shutdownServices.mainnetLaunch?.start();
    if(!startupSignals.signal)shutdownServices.shareCleanup=await startShareVisitCleanup({store});
    if(startupSignals.signal){
      if(!await onStartupFailure())throw Error('Startup shutdown completion unconfirmed.');
      exit(0);
      return;
    }
    if(resetPreview||custodyAPI){
      shutdownServices.financialWorkers=devnetResetPreviewIdle();
      shutdownServices.launchEmails=devnetResetPreviewIdle();shutdownServices.migrationEmails=devnetResetPreviewIdle();
    }else{
    shutdownServices.financialWorkers=startApiFinancialWorkerServices(context);
    shutdownServices.launchEmails=createLaunchPostEmailWorker({store,connection:new Connection(solanaRpcUrl,'finalized'),cluster:solanaCluster});
    shutdownServices.migrationEmails=createMigrationPostEmailWatcher({store,connection:new Connection(solanaRpcUrl,'finalized'),cluster:solanaCluster});
    shutdownServices.launchEmails.start();shutdownServices.migrationEmails.start();
    }
    // A selected app carries no legacy financial constructors into the
    // listener, including through eager object-spread getter evaluation.
    const listenerContext=custodyAPI?Object.fromEntries(['port','host','handle','solanaRpcUrl','store','getPrimaryRich','onClose','env','standalone','lifecycle','signals','exit','logger'].map(name=>[name,context[name]])):context;
    return await startAppListener({...listenerContext,shutdownServices,onStartupFailure,startupSignals});
  }catch(error){
    await onStartupFailure().catch(()=>{});
    throw error;
  }
}
