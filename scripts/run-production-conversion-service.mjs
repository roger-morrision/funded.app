import {readFile} from 'node:fs/promises';
import {prepareProductionConversionService} from '../server/production-conversion-runtime.mjs';
import {createPrivateConversionRecoveryLifecycle} from '../server/private-conversion-recovery-lifecycle.mjs';
import {drainAutomaticRewardTransactions} from '../server/automatic-reward-store.mjs';
import {preflightProductionConversionRestore} from './production-conversion-restore-preflight.mjs';

// Separate private process. Never loads .env, provisions keys/journals, enables
// public Mainnet routes or starts automatic financial submission. Explicit
// recover mode schedules only saved-attempt read-only reconciliation pages.
const [mode,deploymentFile,bindingsFile,...extra]=process.argv.slice(2);
let runtime,recovery,witness;
try{
  if(!['check','serve','recover'].includes(mode)||!deploymentFile||!bindingsFile
    ||extra.length!==(mode==='recover'?2:0))
    throw Error('Use check|serve DEPLOYMENT_JSON BINDINGS_JSON or recover DEPLOYMENT_JSON BINDINGS_JSON MANIFEST EXPECTED_RETAINED_SHA256.');
  const deployment=JSON.parse(await readFile(deploymentFile,'utf8'));
  const bindings=JSON.parse(await readFile(bindingsFile,'utf8'));
  if(mode==='recover'&&(deployment?.spec?.role!=='controller'||deployment.spec.mode!=='recovery-only'
    ||deployment.activation?.status!=='disabled'))throw Error('Recover requires an explicit disabled-signing controller.');
  if(mode==='recover')witness=await preflightProductionConversionRestore({deployment,bindings,
    sourceRevision:process.env.FUNDED_BUILD_ID,manifestBytes:await readFile(extra[0]),expectedManifestSha256:extra[1]});
  runtime=await prepareProductionConversionService({deployment,bindings,sourceRevision:process.env.FUNDED_BUILD_ID});
  if(mode==='check'){
    console.log(JSON.stringify({scope:'runtime-admission-only',...await runtime.inspectAdmission(),listening:false,transactionsSubmitted:0}));
    await runtime.close();
  }else if(mode==='recover'){
    const stop=async()=>{try{await recovery.stop();process.exitCode=recovery.status().faulted?1:0;}catch{process.exitCode=1;}};
    recovery=createPrivateConversionRecoveryLifecycle({runtime,drain:drainAutomaticRewardTransactions,
      close:()=>runtime.close(),onError:()=>{console.error('Private conversion recovery requires reviewed reconciliation.');void stop();}});
    process.once('SIGTERM',stop);process.once('SIGINT',stop);
    await recovery.start();
    if(recovery.status().running)console.log(JSON.stringify({event:'production-conversion-recovery-started',role:'controller',mode:'recovery-only',
      sourceRevision:process.env.FUNDED_BUILD_ID,listening:false,maxSavedAttemptsPerPage:32,
      restoreWitnessSha256:witness.witnessSha256}));
  }else{
    console.log(JSON.stringify({event:'production-conversion-listening',...await runtime.start()}));
    const stop=async()=>{try{await runtime.close();process.exitCode=0;}catch{process.exitCode=1;}};
    process.once('SIGTERM',stop);process.once('SIGINT',stop);
  }
}catch{
  await recovery?.stop().catch(()=>{});
  await runtime?.close().catch(()=>{});
  console.error('Production conversion startup refused. Check reviewed release, role bindings, existing journals and exact activation approval.');
  process.exitCode=1;
}
