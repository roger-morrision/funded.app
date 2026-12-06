import {isDeepStrictEqual} from 'node:util';
import bs58 from 'bs58';
import {PublicKey,Transaction} from '@solana/web3.js';
import {SharedRpcConnection as Connection} from '../rpc-connection.mjs';
import {ensureMintAutomationV3} from '../mint-automation-v3.mjs';
import {deriveMintPolicyV3} from '../../mint-router-v3.js';
import {deriveAgencyPolicyV3} from '../../agency-mint-router-v3.js';
import {buildV3PolicyApproval,buildV3PolicyDisbursement} from '../v3-policy-builders.mjs';
import {createAutomaticRewardChain} from '../automatic-reward-chain.mjs';
import {createRewardScheduler} from '../reward-scheduler.mjs';
import {submitCreatorSettlement,creatorSettlementRetryState} from '../creator-settlement-transaction.mjs';
import {verifyV3LaunchRouterReadiness,retryUnavailableReadiness,readinessRejection} from '../v3-launch-readiness.mjs';
import {loadFinalizedV3Settlement} from '../v3-settlement-proof.mjs';
import {loadFinalizedV3RewardFunding} from '../v3-reward-funding-proof.mjs';
import {reconcileV3Allocations} from '../v3-allocation-reconciliation.mjs';
import {holderShareFundedByCombinedRecord} from '../v3-reward-funding-records.mjs';
import {financialRecordNetwork} from '../financial-network.mjs';
import {signTransaction} from '../transaction-signing.mjs';
import {withFundingProofDeadline} from '../v3-funding-proof-deadline.mjs';
import {batchWithdrawalId,MAX_RECIPIENT_BATCH} from '../v3-batch-funding.mjs';
import {enrollHolderPools} from '../v3-holder-enrollment.mjs';
import {automationRecipients,referralPoolLedger,referralPoolWallet,REFERRAL_POOL_LEVELS} from '../v3-referral-pool.mjs';

// Automatic category payouts for one token: every unfunded settlement of a
// category goes out in one disbursement instead of one transaction per fee
// collection. Each member keeps its own ledger row (own amount, shared
// signature and `batch` record); the signed transaction is journaled on every
// member before broadcast so a restart can only finish or provably retry it.
const KINDS={
  'holder-reward-funding':{kind:'holder-reward',ledger:'v3HolderRewardFunding',category:0,beneficiary:1,flag:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED'},
  'community-funding':{kind:'community',ledger:'v3CommunityFunding',category:5,beneficiary:7,flag:'FUNDED_V3_COMMUNITY_FUNDING_ENABLED'},
  'operations-payout':{kind:'operations',ledger:'v3OperationsPayout',category:1,beneficiary:3,flag:'FUNDED_V3_OPERATIONS_PAYOUT_ENABLED'},
  // Pooled referral coins: each referral vault is swept to the pool wallet; the app ledger owes the referrers.
  ...Object.fromEntries(REFERRAL_POOL_LEVELS.map(level=>[`referral-pool-${level}`,{kind:'referral-pool',level,
    ledger:referralPoolLedger(level),category:level+1,beneficiary:level+3,flag:'FUNDED_V3_REFERRAL_POOL_ENABLED'}]))};
const share=(spec,plan)=>spec.kind==='holder-reward'?plan.creatorDirected?.holderLamports
  :spec.kind==='community'?plan.protocol?.communityLamports
  :spec.kind==='referral-pool'?plan.protocol?.referralLamports?.[spec.level-1]:plan.protocol?.operationsLamports;
const protocolPayout=kind=>kind==='operations'||kind==='referral-pool';

export function createV3CategoryBatchRoutes({body,store,solanaCluster,solanaRpcUrl,v3AuthorityKeypair,rewardStore,
  requireAuthorized=()=>false,respond,env=process.env,
  ensureAutomation=ensureMintAutomationV3,
  connectionFactory=(url,options='finalized')=>new Connection(url,options),
  proofTimeoutMs=85_000,
  verifyReadiness=verifyV3LaunchRouterReadiness,
  rewardChainFactory=createAutomaticRewardChain,
  schedulerFactory=createRewardScheduler,
  loadSettlement=loadFinalizedV3Settlement,
  loadFunding=loadFinalizedV3RewardFunding,
  submitTransaction=submitCreatorSettlement,
  retryState=creatorSettlementRetryState}){
  const json=(res,...args)=>{respond(res,...args);return true;};
  const note=(stage,error)=>console.error(JSON.stringify({event:'v3_category_batch_pending',stage,
    reason:String(error?.message||error||'unverified').replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300)}));
  return async function handleV3CategoryBatch(req,res,url){
    if(req.method!=='POST'||url.pathname!=='/api/keeper/disburse-v3-batch')return false;
    if(!requireAuthorized(req,res))return true;
    const input=await body(req),spec=KINDS[String(input?.action||'')];
    if(!spec||env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED!=='true'||env[spec.flag]!=='true')
      return json(res,503,{error:'Automatic category disbursement is not activated.'});
    if(solanaCluster!=='devnet')return json(res,403,{error:'V3 category disbursement requires the Devnet app origin.'});
    const {kind,ledger,category,beneficiary}=spec;
    let mint;
    try{mint=new PublicKey(String(input.mint||'')).toBase58();}catch{return json(res,400,{error:'A valid mint is required.'});}
    const requested=[...new Set(Array.isArray(input.collectionSignatures)?input.collectionSignatures.map(String):[])].sort();
    if(requested.length>MAX_RECIPIENT_BATCH||requested.some(source=>!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(source)))
      return json(res,400,{error:'A bounded list of valid collection signatures is required.'});
    const programId=String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||'').trim(),approvedHash=String(env.FUNDED_V3_PROGRAM_DATA_SHA256||'').trim();
    if(!programId||!/^[a-f0-9]{64}$/i.test(approvedHash))return json(res,503,{error:'The approved V3 Devnet program is not configured.'});
    let authority;try{authority=v3AuthorityKeypair();}catch{}
    let state=await store.read();
    const launch=state.launches?.[mint];
    if(!authority?.publicKey||!launch?.onchainVerified||!financialRecordNetwork(launch,solanaCluster)||launch.mint!==mint
      ||launch.pumpFeeRoute?.scope!=='per-mint-v3'||launch.pumpFeeRoute.programId!==programId)
      return json(res,409,{error:'A verified V3 launch is required.'});
    let operationsRecipient;
    if(kind==='operations'){
      try{operationsRecipient=new PublicKey(env.FUNDED_V3_OPERATIONS_RECIPIENT);}
      catch{return json(res,503,{error:'The approved Devnet operations recipient is not configured.'});}
    }
    if(kind==='referral-pool'){
      const pool=referralPoolWallet(env,solanaCluster);
      if(!pool)return json(res,503,{error:'The referral pool wallet is not configured.'});
      operationsRecipient=new PublicKey(pool);
    }
    const connection=connectionFactory(solanaRpcUrl);
    const chain=rewardChainFactory({connection,programId,authority,cluster:solanaCluster,expectedProgramDataSha256:approvedHash});
    const recipient=operationsRecipient||await chain.ensureVault(mint),payee=recipient.toBase58();
    const proofInput=(batch,total=BigInt(batch.totalAmount))=>({programId,mint,cluster:solanaCluster,authority:authority.publicKey,
      creator:launch.creatorWallet,initialAuthority:launch.pumpFeeRoute.initialAuthority,withdrawalId:Buffer.from(batch.withdrawalId,'hex'),
      category,amount:total,recipient,split:launch.pumpFeeRoute.protocolSplit,protectedPolicy:true,beneficiary,
      holderAmount:kind==='holder-reward'?total:0n});
    const pending=(signature,batch)=>json(res,202,{status:'verification-pending',signature,mint,action:input.action,
      collections:batch.sources.map(item=>item.source),amountLamports:batch.totalAmount,retryable:true});
    const complete=async(batch,funded,signature)=>{
      if(kind==='holder-reward'){
        const chainNow=rewardChainFactory({connection,programId,authority,cluster:solanaCluster,expectedProgramDataSha256:approvedHash});
        try{await enrollHolderPools({rewardStore,schedulerFactory,chain:chainNow,launch,mint,recipient:payee,funded,
          members:batch.sources.map(item=>({ledgerKey:item.source,amount:item.amount})),total:batch.totalAmount,solanaCluster,env});}
        catch(error){note('holder-enrollment',error);throw error;}
      }
      const done=await store.update(current=>{
        for(const item of batch.sources){
          const row=current[ledger]?.[item.source];
          if(!row||row.signature!==signature||row.recipient!==payee||!isDeepStrictEqual(row.batch,batch))return false;
        }
        for(const item of batch.sources)current[ledger][item.source]={...funded,amount:item.amount,batchTotalAmount:batch.totalAmount,
          collectionSignature:item.source,batch,status:'finalized',finalizedAt:current[ledger][item.source].finalizedAt||new Date().toISOString()};
        return true;
      });
      return done?json(res,200,{status:'finalized',mint,action:input.action,collections:batch.sources.map(item=>item.source),
        amountLamports:batch.totalAmount,signature}):json(res,409,{error:'Finalized funding state changed; reconcile its signature.'});
    };
    const verifyFunded=(funded,signature,batch)=>funded&&financialRecordNetwork(funded,solanaCluster,{legacyDevnet:true})
      &&funded.balanceDeltaVerified===true&&funded.signature===signature&&funded.mint===mint&&funded.programId===programId
      &&funded.recipient===payee&&funded.amount===batch.totalAmount&&funded.category===category;
    const open=Object.values(state[ledger]||{}).find(row=>row?.batch&&row.status!=='finalized'&&row.mint===mint&&row.category===category);
    let openBatch=null,openSignature=null;
    if(open){
      openBatch=open.batch;openSignature=open.signature;
      const members=openBatch.sources.map(item=>state[ledger]?.[item.source]);
      if(members.some(row=>!row||row.signature!==openSignature||!isDeepStrictEqual(row.batch,openBatch)))
        return json(res,409,{error:'The saved combined payout is inconsistent. Contact support before retrying.'});
      let funded,retry;
      try{
        const completed=await withFundingProofDeadline({connectionFactory,url:solanaRpcUrl,store,timeoutMs:proofTimeoutMs},async({connection:read})=>{
          const proof=await loadFunding({connection:read,signature:openSignature,...proofInput(openBatch)});
          if(verifyFunded(proof,openSignature,openBatch))return{funded:proof};
          return{retry:await retryState({connection:read,signatures:[openSignature],blockhash:open.blockhash,
            receiptAddress:open.receiptAddress,lastValidBlockHeight:open.lastValidBlockHeight})};
        });
        ({funded,retry}=completed.value);
      }catch(error){note('recovery-proof',error);return pending(openSignature,openBatch);}
      if(funded)return complete(openBatch,funded,openSignature);
      note('recovery-unproven',retry?.reason||'no finalized proof');
      if(!retry?.retry)return pending(openSignature,openBatch);
    }
    const payable=new Map();
    for(const source of openBatch?openBatch.sources.map(item=>item.source):requested){
      const settled=state.v3Settlements?.[source],collection=state.collections?.[source],plan=settled?.allocationPlan;
      if(settled?.mint!==mint||settled.status!=='finalized'||plan?.status!=='allocated-not-funded'||collection?.mint!==mint
        ||collection.status!=='collected'||collection.onchainVerified!==true||(!openBatch&&state[ledger]?.[source]))continue;
      if(kind==='holder-reward'&&holderShareFundedByCombinedRecord(state,source,plan.creatorDirected))continue;
      const amount=share(spec,plan);
      if(/^[1-9]\d*$/.test(String(amount||'')))payable.set(source,String(amount));
    }
    const sources=[...payable.keys()].sort();
    if(openBatch&&sources.join()!==openBatch.sources.map(item=>item.source).join())
      return json(res,409,{error:'A saved combined payout no longer matches its collections. Contact support before retrying.'});
    // Referral pool sweeps have no single-collection route, so one collection is a valid batch.
    if(sources.length<(kind==='referral-pool'?1:2))return json(res,409,{error:kind==='referral-pool'
      ?'No unswept referral allocation remains for this coin and level.':'Fewer than two unfunded collections remain; the single-collection payout handles them.'});
    let verified;
    try{
      const completed=await withFundingProofDeadline({connectionFactory,url:solanaRpcUrl,store,timeoutMs:proofTimeoutMs},
        async({connection:read,store:proofStore,signal})=>{
          const reject=(status,error)=>({rejection:{status,error}});
          const readiness=await retryUnavailableReadiness(()=>verifyReadiness({connection:read,programId,cluster:solanaCluster,
            expectedProgramDataSha256:approvedHash,mint,creatorWallet:launch.creatorWallet,
            initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit}));
          if(!readiness.ready||sources.some(source=>readiness.configuredRouter!==state.collections[source].router)){
            const rejection=readinessRejection(readiness);return reject(rejection.status,rejection.error);
          }
          if(!readiness.protectedPolicy)return reject(409,'Combined payouts require the protected V3 on-chain policy.');
          let current;
          try{current=await reconcileV3Allocations({store:proofStore,connection:read,mint,loadSettlement,cluster:solanaCluster});}
          catch(error){signal.throwIfAborted();return reject(409,String(error.message||error));}
          const readChain=rewardChainFactory({connection:read,programId,authority,cluster:solanaCluster,expectedProgramDataSha256:approvedHash});
          if(!(await readChain.readiness()).constrainedPayouts)return reject(503,'The V3 reward vault program or current authority is not verified.');
          signal.throwIfAborted();
          return{current};
        });
      verified=completed.value;await completed.commit();
    }catch(error){
      if(error?.code!=='V3_PROOF_TIMEOUT')throw error;
      return json(res,503,{error:error.message,code:error.code,retryable:true});
    }
    if(verified.rejection)return json(res,verified.rejection.status,{error:verified.rejection.error});
    state=verified.current;
    const members=sources.map(source=>({source,amount:payable.get(source),settlementSignature:state.v3Settlements[source].settlementSignature}));
    const total=members.reduce((sum,item)=>sum+BigInt(item.amount),0n);
    const batch=openBatch||{withdrawalId:batchWithdrawalId(spec.level?`${kind}-${spec.level}`:kind,members.map(item=>item.settlementSignature)).toString('hex'),
      totalAmount:String(total),sources:members.map(({source,amount})=>({source,amount}))};
    if(String(total)!==batch.totalAmount)return json(res,409,{error:'The combined payout amount changed. Refresh and retry.'});
    const firstSettled=state.v3Settlements[sources[0]];
    const automationInput={programId,mint,creator:launch.creatorWallet,
      policy:(launch.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined?deriveAgencyPolicyV3:deriveMintPolicyV3)(programId,mint).address};
    const chosen=await automationRecipients({connection,...automationInput,upline:firstSettled.referralUpline,env,cluster:solanaCluster,store});
    if(kind==='referral-pool'&&!chosen.pooled)
      return json(res,409,{error:'This coin pays referrers per level; its referral vaults are not pooled.'});
    await ensureAutomation({connection,authority,...automationInput,recipients:chosen.recipients});
    const payoutInput={programId,mint,authority:authority.publicKey,creator:launch.creatorWallet,
      withdrawalId:Buffer.from(batch.withdrawalId,'hex'),category,amount:total,recipient,split:launch.pumpFeeRoute.protocolSplit,auto:true};
    const holderAmount=kind==='holder-reward'?total:0n;
    const payout=buildV3PolicyDisbursement({...payoutInput,beneficiary,holderAmount});
    const approval=protocolPayout(kind)?buildV3PolicyApproval({...payoutInput,beneficiary}):null;
    if(protocolPayout(kind)){
      const[balance,rentMinimum]=await Promise.all([connection.getBalance(recipient,'finalized'),connection.getMinimumBalanceForRentExemption(0,'finalized')]);
      if(BigInt(balance)+total<BigInt(rentMinimum))
        return json(res,409,{error:'The payout recipient needs a funded Devnet wallet before this small SOL payout can satisfy account rent.',
          recipient:payee,minimumTopUpLamports:String(BigInt(rentMinimum)-BigInt(balance))});
    }
    const latest=await connection.getLatestBlockhash('finalized');
    const transaction=new Transaction({feePayer:authority.publicKey,recentBlockhash:latest.blockhash})
      .add(...(approval?[approval.instruction,payout.instruction]:[payout.instruction]));
    await signTransaction(transaction,[authority],{mode:'partial'});
    const signature=bs58.encode(transaction.signature);
    const locked=await store.update(current=>{
      for(const source of sources){
        const settled=current.v3Settlements?.[source],row=current[ledger]?.[source];
        if(settled?.status!=='finalized'||!isDeepStrictEqual(settled.allocationPlan,state.v3Settlements[source].allocationPlan)
          ||row?.status==='finalized'||(row?.signature??null)!==openSignature)return false;
      }
      current[ledger]||={};
      for(const item of batch.sources)current[ledger][item.source]={status:'verification-pending',signature,collectionSignature:item.source,
        mint,category,recipient:payee,amount:item.amount,cluster:solanaCluster,programId,batch,
        signedTransaction:transaction.serialize().toString('base64'),receiptAddress:payout.withdrawal.toBase58(),
        lastValidBlockHeight:latest.lastValidBlockHeight,blockhash:transaction.recentBlockhash,startedAt:new Date().toISOString()};
      return true;
    });
    if(!locked)return json(res,409,{error:'V3 funding state changed before submission.'});
    let funded;
    try{
      const submitted=await submitTransaction({connection,transaction,authority,automatic:true});
      if(submitted!==signature)return pending(signature,batch);
      funded=await loadFunding({connection,signature,...proofInput(batch)});
    }catch(error){note('submit-or-proof',error);return pending(signature,batch);}
    if(!verifyFunded(funded,signature,batch)){note('proof-mismatch',funded?`recipient=${funded.recipient===payee} amount=${funded.amount}/${batch.totalAmount} category=${funded.category}`:'no proof');return pending(signature,batch);}
    return complete(batch,funded,signature);
  };
}
