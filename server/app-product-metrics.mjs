import {createProductMetricsStore,createProductMetricsHandler,confirmedProductTotals} from './product-metrics.mjs';
import {createV3ProductEvidenceReader} from './v3-product-evidence.mjs';
import {financialOperations} from './product-insights.mjs';

// Compose current native evidence with the operator-only metrics route. The
// historical receipt reader is kept outside this monetary projection.
export function createAppProductMetrics({databaseUrl,store,connection,cluster,programId,expectedProgramDataSha256,
 origin,authorized,charge,readPaymentHistory,readRewards}){
 const metrics=createProductMetricsStore(databaseUrl);
 const readEvidence=createV3ProductEvidenceReader({store,connection,cluster,programId,expectedProgramDataSha256});
 const stop=()=>{readEvidence.stop();metrics.stop();};
 const drain=async()=>{await Promise.all([readEvidence.drain(),metrics.drain()]);};
 const lifecycle=Object.freeze({stop,drain,async close(){stop();await drain();await metrics.close();}});
 const handle=createProductMetricsHandler({metrics,cluster,origin,authorized,charge,
  confirmedTotals:async()=>{
   const [{state,evidence},history,rewards]=await Promise.all([readEvidence(),readPaymentHistory(),readRewards()]);
   return{...confirmedProductTotals(state,evidence,cluster,history),
    financialProcessing:financialOperations(state,rewards,cluster).timing,tradingActivity:await metrics.trades(cluster)};
  },
 });
 return Object.freeze({handle,lifecycle});
}
