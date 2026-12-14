import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import {loadCommunityAppOwner} from './community-app-owner.mjs';
import {SharedRpcConnection} from './rpc-connection.mjs';
import {communityProgramForLaunch} from './community-program-config.mjs';
import {createCommunityClaimService} from './community-claim-service.mjs';
import {createCommunityAutoDelivery} from './community-auto-delivery.mjs';
import {findRecentCommunityMigration,createMigrationCandidateReader} from './community-migration-discovery.mjs';
import {rpcQuotaExhausted,retryableRpcError,rpcWorkerWaitMs} from '../rpc-retry.js';
import {createCommunityReceiptCache} from './community-receipt-cache.mjs';
import {retireExpiredUnsignedCommunityExecutions} from './community-execution-journal.mjs';
import {communityMintBudget} from './community-mint-budget.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash} from './devnet-generation-financial-boundary.mjs';

const unavailableRpc=error=>rpcQuotaExhausted(error)||retryableRpcError(error)
  ||/\b50[0234]\b|fetch failed|upstream is unavailable|operation was aborted|timeout/i.test(String(error?.message||error));
const expired=(record,at)=>Number.isSafeInteger(record?.manifest?.expiresAt)&&Math.floor(at/1000)>=record.manifest.expiresAt;
const pendingSigned=row=>Boolean(row?.signature&&row.status!=='failed-finalized'&&(row.status!=='finalized'||!row.proof));
const pendingNative=row=>Boolean(row?.signature&&row.status!=='failed-finalized'&&row.mintDebitMaximumLamports&&!row.mintDebitProof);

// Runs inside the primary API process. All sends have durable journals and
// on-chain payment PDAs, so process restarts and manual recovery cannot double pay.
export function createCommunityDeliveryRuntime({store,automaticRewardStore,solanaCluster,solanaRpcUrl,
  fundedTokenMint,getPrimaryRich,v3AuthorityKeypair,env=process.env,logger=console,
  connection=new SharedRpcConnection(solanaRpcUrl,'finalized'),serviceFactory=createCommunityClaimService,
  deliveryFactory=createCommunityAutoDelivery,findMigration=findRecentCommunityMigration, scanPools=createMigrationCandidateReader(),
  scheduleTimeout=setTimeout,cancelTimeout=clearTimeout,now=Date.now,generation}) {
  const enabled=solanaCluster==='devnet'&&env.FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED==='true';
  const running={prepare:false,deliver:false},timers={},retryAfter={prepare:20_000,deliver:20_000};
  const worker=createWorkerLifecycle({name:'community-auto-delivery',scheduleTimeout,cancelTimeout});
  let started=false,deliveryWakePending=false,rpcRetryAt=0;
  const timerTokens={},timerDue={};
  let appOwnerKey;
  const appOwner=()=>{if(appOwnerKey===undefined)appOwnerKey=loadCommunityAppOwner(env,{cluster:solanaCluster});return appOwnerKey;};
  function cooldown(error){
    const delay=Math.max(rpcRetryAt-now(),rpcWorkerWaitMs(error,60_000));
    retryAfter.prepare=retryAfter.deliver=delay;rpcRetryAt=now()+delay;
  }
  function wakeDelivery(record){
    if(!started||worker.stopped||record?.snapshotBasis!=='pump-migration'||record.openingSignature
      ||!Number.isSafeInteger(record.manifest?.expiresAt)||expired(record,now()))return;
    if(running.deliver){deliveryWakePending=true;return;}
    const delay=Math.max(1000,rpcRetryAt-now()),due=now()+delay;
    if(timers.deliver&&timerDue.deliver<=due&&timerDue.deliver>=rpcRetryAt)return;
    schedule('deliver',delay);
  }
  // Only remember immutable, finalized payment proofs within this process.
  // Restarting or eviction simply causes a fresh on-chain verification.
  const completed=new Set();
  const remember=key=>{if(completed.size>=8192)completed.delete(completed.values().next().value);completed.add(key);};
  // Scheduling hints only: a signature status never substitutes for payment
  // proof. Keep missing attempts revisitable while rotating bounded status reads.
  const pendingRecovery=new Map();
  async function recoveryLeaves(record,attempt,budgeted){
    if(expired(record,now())&&!budgeted){pendingRecovery.delete(record.mint);return [];}
    const pending=record.manifest.leaves.filter(leaf=>pendingSigned(attempt(leaf.recipient))||budgeted&&pendingNative(attempt(leaf.recipient)));
    if(!pending.length){pendingRecovery.delete(record.mint);return [];}
    const bySignature=new Map(pending.map(leaf=>[attempt(leaf.recipient).signature,leaf]));
    const state=pendingRecovery.get(record.mint)||{cursor:0,missing:new Set(),native:new Set()};
    pendingRecovery.set(record.mint,state);
    for(const signature of state.missing)if(!bySignature.has(signature))state.missing.delete(signature);
    for(const signature of state.native)if(!bySignature.has(signature))state.native.delete(signature);
    const selected=new Set([...state.missing].slice(0,128));
    const start=state.cursor%pending.length;let scanned=0;
    for(;scanned<pending.length&&selected.size<256;scanned++)selected.add(attempt(pending[(start+scanned)%pending.length].recipient).signature);
    const signatures=[...selected],response=await connection.getSignatureStatuses(signatures,{searchTransactionHistory:true});
    if(!Array.isArray(response?.value)||response.value.length!==signatures.length||Array.from(response.value).some(status=>status!==null&&
      (!status||!['processed','confirmed','finalized'].includes(status.confirmationStatus)||!Object.hasOwn(status,'err')||status.err===undefined)))
      throw new Error('Incomplete community pending signature status response.');
    state.cursor=(start+scanned)%pending.length;
    response.value.forEach((status,index)=>{
      if(status===null||status.confirmationStatus==='finalized'&&status.err!==null)state.missing.add(signatures[index]);
      else state.missing.delete(signatures[index]);
      if(budgeted&&status?.confirmationStatus==='finalized'&&status.err===null
        &&pendingNative(attempt(bySignature.get(signatures[index]).recipient)))state.native.add(signatures[index]);
      else state.native.delete(signatures[index]);
    });
    // Preserve one missing-original slot. Budgeted successful originals get at
    // most the remaining three/four slots; status is only a scheduling hint.
    const recoveries=[];
    const signature=state.missing.values().next().value;
    if(signature){state.missing.delete(signature);state.missing.add(signature);recoveries.push({leaf:bySignature.get(signature),reconcileOnly:false});}
    for(const original of [...state.native].slice(0,4-recoveries.length)){
      state.native.delete(original);state.native.add(original);
      recoveries.push({leaf:bySignature.get(original),reconcileOnly:true});
    }
    return recoveries;
  }
  async function tick({preparationOnly=false}={}){
    const mode=preparationOnly?'prepare':'deliver';
    if(!enabled||running[mode]||worker.stopped||now()<rpcRetryAt)return;
    running[mode]=true;retryAfter[mode]=20_000;
    let submitted=0,paid=0,prepared=0,waiting=0,examined=0,progressUntil=0;
    const progress=record=>{const deadline=record?.manifest?.expiresAt;
      if(Number.isSafeInteger(deadline)&&!expired(record,now()))progressUntil=Math.max(progressUntil,deadline);};
    const failures=[];
    try{
      const app=await store.read(),ledger=await automaticRewardStore.read();
      const configured=JSON.parse(env.FUNDED_COMMUNITY_RESERVE_RECEIPTS_JSON||'{}');
      const launches=Object.values(app.launches||{}).filter(launch=>launch.onchainVerified&&launch.cluster==='devnet'
        &&launch.pumpFeeRoute?.scope==='per-mint-v3'&&Number(launch.communityAirdrop?.reservedTokens)>0);
      // Serve the earliest live immutable deadline before expired reconciliation.
      if(!preparationOnly){
        const at=now(),rank=launch=>{const record=ledger.communityDrops?.[launch.mint];
          return Number.isSafeInteger(record?.manifest?.expiresAt)&&!expired(record,at)?record.manifest.expiresAt:Infinity;};
        launches.sort((a,b)=>rank(a)-rank(b)||Number(Boolean(ledger.communityDrops?.[a.mint]?.openingSignature))
          -Number(Boolean(ledger.communityDrops?.[b.mint]?.openingSignature)));
      }
      const pending=preparationOnly?launches.filter(l=>!ledger.communityDrops?.[l.mint]
        &&(app.communityReserveReceipts?.[l.mint]?.signature||configured[l.mint])).map(l=>l.mint):[];
      let preparationPending=pending.length;
      const candidates=preparationOnly?await scanPools(connection,pending):null;
      for(const launch of launches){
        if(worker.stopped)break;
        try{
          await requireGenerationFinancialBoundary({generation,store,rewardStore:automaticRewardStore,mint:launch.mint,operation:'community',intentId:`community:${launch.mint}:worker`,intentHash:generationBoundaryHash({mint:launch.mint,creator:launch.creatorWallet,reserve:launch.communityAirdrop}),phase:'acquire'});
          const saved=ledger.communityDrops?.[launch.mint];
          if(!preparationOnly&&expired(saved,now())&&['open',...saved.manifest.leaves.map(leaf=>leaf.recipient)].some(action=>{
            const row=app.communityExecutions?.[`community:${launch.mint}:${action}`];
            return row&&!row.signature&&!row.signedTransaction&&['preparing','preparation-cancelled'].includes(row.status);
          }))await retireExpiredUnsignedCommunityExecutions({store,record:saved,now});
          if(!preparationOnly&&!saved){waiting++;continue;}
          const attempt=action=>app.communityExecutions?.[`community:${launch.mint}:${action}`];
          const fundingSignature=app.communityReserveReceipts?.[launch.mint]?.signature||configured[launch.mint];
          // The batched pool scan is the cheap preparation gate. Old, unfunded
          // and unmigrated launches must not delay a new migration's bank.
          if(preparationOnly){
            if(saved){wakeDelivery(saved);continue;}
            if(!fundingSignature||!candidates.has(launch.mint)){waiting++;continue;}
          }
          // A bounded live page must return to the next page before historical
          // signed-attempt reconciliation consumes the remaining window.
          if(!preparationOnly&&expired(saved,now())&&launches.some(other=>{
            const live=ledger.communityDrops?.[other.mint];
            return live&&!expired(live,now())&&live.manifest.leaves.some(leaf=>
              !completed.has([live.mint,live.manifest.root,live.openingSignature,leaf.index,leaf.recipient,leaf.amount].join(':')));
          })){waiting++;continue;}
          const config=communityProgramForLaunch(launch,env,v3AuthorityKeypair);
          const budgeted=Boolean(communityMintBudget(app,{cluster:solanaCluster,mint:launch.mint,
            authority:config.authority,programId:config.programId,approvedHash:config.expectedHash}));
          if(!preparationOnly&&expired(saved,now())&&!pendingSigned(attempt('open'))
            &&!saved.manifest.leaves.some(leaf=>pendingSigned(attempt(leaf.recipient))||budgeted&&pendingNative(attempt(leaf.recipient)))){waiting++;continue;}
          let record=ledger.communityDrops?.[launch.mint];
          const eligibilityMint=record?.eligibilityMint||(getPrimaryRich?(await getPrimaryRich()).fundedMint:fundedTokenMint);
          const serviceConnection=preparationOnly?connection:createCommunityReceiptCache(connection);
          const service=serviceFactory({connection:serviceConnection,store:automaticRewardStore,generation,programId:config.programId,
            authority:config.authority,eligibilityMint,cluster:solanaCluster,
            expectedCommunityProgramDataSha256:config.expectedHash,accountSetup:config.accountSetup});
          if(record&&record.snapshotBasis!=='pump-migration'){waiting++;continue;}
          if(!record){
            if(!preparationOnly){waiting++;continue;}
            const migrationSignature=await findMigration(connection,launch.mint,candidates.get(launch.mint));
            if(!migrationSignature){waiting++;continue;}
            record=await service.prepare({mint:launch.mint,creator:launch.creatorWallet,
              reservedTokens:Number(launch.communityAirdrop.reservedTokens),fundingSignature,migrationSignature});
            prepared++;
            preparationPending--;
            wakeDelivery(record);
            continue;
          }
          const delivery=deliveryFactory({connection,store,service,generation,authority:v3AuthorityKeypair(),
            programId:config.programId,approvedHash:config.expectedHash,appOwner:appOwner()});
          if(!record.openingSignature){
            const result=await delivery.open(record);
            if(['opened','finalized'].includes(result.status)
              ||result.status==='verification-pending'&&result.signature&&result.signature!==attempt('open')?.signature)progress(record);
            if(!['opened','finalized'].includes(result.status)){waiting++;continue;}
            record=await service.prepared(launch.mint);
          }else await delivery.open(record);
          // Rotate a bounded page so delayed recipients cannot starve later wallets.
          const count=record.manifest.leaves.length;
          const cursor=Number(ledger.communityDeliveryCursors?.[launch.mint]||0)%Math.max(1,count);
          const recovery=await recoveryLeaves(record,attempt,budgeted);
          let pageError=null;
          const unsigned=leaf=>!attempt(leaf.recipient)?.signature
            &&!completed.has([record.mint,record.manifest.root,record.openingSignature,leaf.index,leaf.recipient,leaf.amount].join(':'));
          const unsignedLive=()=>!expired(record,now())&&record.manifest.leaves.some(unsigned);
          // A signed attempt still needs proof, but must not delay the last
          // never-submitted allocations inside their fixed eligibility window.
          if(unsignedLive())progress(record);
          const eligible=leaf=>!worker.stopped&&(!expired(record,now())||pendingSigned(attempt(leaf.recipient)))
            &&(!unsignedLive()||unsigned(leaf))
            &&!completed.has([record.mint,record.manifest.root,record.openingSignature,leaf.index,leaf.recipient,leaf.amount].join(':'));
          const payLeaf=async(leaf,pay=entry=>delivery.pay(record,entry))=>{
            if(worker.stopped)return false;
            // Expired eligibility never starts a fresh proof/payment attempt.
            // Saved signed attempts still enter the ordinary receipt verifier.
            if(expired(record,now())&&!pendingSigned(attempt(leaf.recipient))&&!(budgeted&&pendingNative(attempt(leaf.recipient))))return false;
            const proofKey=[record.mint,record.manifest.root,record.openingSignature,leaf.index,leaf.recipient,leaf.amount].join(':');
            if(completed.has(proofKey))return false;
            examined++;
            try{
              const result=await pay(leaf);
              if(result.status==='finalized'||result.status==='verification-pending'
                &&result.signature&&result.signature!==attempt(leaf.recipient)?.signature)progress(record);
              if(result.status==='finalized'||result.status==='already-paid'){paid++;remember(proofKey);}
              else if(result.status==='verification-pending')submitted++;
              else if(['expired','ineligible','unavailable','expired-unlanded','reconciliation-pending'].includes(result.status))waiting++;
              else failures.push({mint:launch.mint,recipient:leaf.recipient,reason:result.status});
            }catch(error){
              if(unavailableRpc(error)){pageError ||=error;cooldown(error);throw error;}
              failures.push({mint:launch.mint,recipient:leaf.recipient,reason:safeReason(error)});
            }
            return true;
          };
          const recoveredRecipients=new Set();
          await Promise.allSettled(recovery.map(async({leaf,reconcileOnly})=>{
            if(await payLeaf(leaf,reconcileOnly?entry=>delivery.reconcileOriginal(record,entry):undefined))recoveredRecipients.add(leaf.recipient);
          }));
          if(pageError)throw pageError;
          const recovered=recoveredRecipients.size;
          let checked=0;
          while(checked<Math.min(count,8-recovered)&&!worker.stopped&&!pageError&&now()>=rpcRetryAt){
            const leaves=[];
            while(checked<Math.min(count,8-recovered)&&leaves.length<4){
              const leaf=record.manifest.leaves[(cursor+checked++)%count];
              if(recoveredRecipients.has(leaf.recipient)||!eligible(leaf))continue;
              leaves.push(leaf);
            }
            if(!leaves.length)continue;
            const pay=delivery.prepareWave?await delivery.prepareWave(record,leaves):leaf=>delivery.pay(record,leaf);
            // A new group never inherits the prior group's bank or quote.
            // Drain every started payment before releasing single-flight.
            await Promise.allSettled(leaves.map(leaf=>payLeaf(leaf,pay)));
            if(pageError)throw pageError;
          }
          await automaticRewardStore.transaction(state=>{(state.communityDeliveryCursors||={})[launch.mint]=(cursor+checked)%Math.max(1,count);});
        }catch(error){
          if(unavailableRpc(error))throw error;
          failures.push({mint:launch.mint,reason:safeReason(error)});
        }
      }
      if(preparationOnly&&now()>=rpcRetryAt)retryAfter.prepare=preparationPending>0?5000:20_000;
      if(!preparationOnly&&now()>=rpcRetryAt&&progressUntil>Math.floor(now()/1000))retryAfter.deliver=1000;
    }catch(error){
      if(unavailableRpc(error)){
        // Stop the pass at the first transport failure. Both loops share the
        // cooldown, so an outage cannot fan out across every mint and wallet.
        cooldown(error);
      }
      failures.push({reason:safeReason(error)});
    }finally{
      if(mode==='deliver'&&deliveryWakePending){
        deliveryWakePending=false;
        if(now()>=rpcRetryAt){retryAfter.deliver=Math.min(retryAfter.deliver,1000);if(timers.deliver)schedule('deliver',retryAfter.deliver);}
      }
      const status={status:failures.length?'degraded':submitted?'distributing':'ready',cluster:'devnet',
        checkedAt:new Date(now()).toISOString(),prepared,examined,paid,submitted,waiting,failures,retryAfterMs:retryAfter[mode]};
      try{await automaticRewardStore.transaction(state=>{state[preparationOnly?'communityPreparationStatus':'communityDeliveryStatus']=status;});}
      finally{running[mode]=false;}
      if(failures.length)logger.error(JSON.stringify({event:'community_delivery_degraded',mode,...status}));
    }
  }
  function safeReason(error){return String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,180);}
  // Capture migration holdings independently of slow recipient payments.
  // A large distribution must not delay the next coin's exact-slot snapshot.
  function schedule(mode,delay=retryAfter[mode]){
    if(!started||worker.stopped)return;
    if(timers[mode])worker.cancelTimeout(timers[mode]);
    const token={};timerTokens[mode]=token;const wait=Math.max(delay,rpcRetryAt-now());timerDue[mode]=now()+wait;
    timers[mode]=worker.timeout(async()=>{
      if(worker.stopped||timerTokens[mode]!==token)return;
      delete timers[mode];delete timerDue[mode];
      try{await tick({preparationOnly:mode==='prepare'});}
      catch(error){logger.error(safeReason(error));throw error;}
      finally{if(!timers[mode])schedule(mode);}
    },wait);timers[mode].unref?.();
  }
  return {enabled,tick:options=>worker.run(()=>tick(options)),stop:worker.stop,drain:worker.drain,
    start(){if(enabled&&!started&&!worker.stopped){started=true;schedule('prepare');schedule('deliver');}}};
}
