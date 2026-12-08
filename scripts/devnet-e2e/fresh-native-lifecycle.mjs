// Read-only acceptance for one explicitly identified fresh native collection.
// Snapshots contain {cluster,programId,approvedHash,slot,state,ledger}; obtain
// BEFORE before the buy and AFTER after the normal workers have finalized.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Connection} from '@solana/web3.js';
import {verifyRecordedV3Settlements} from '../../server/v3-settlement-status.mjs';
import {createAutomaticPayoutVerifier} from '../../server/x-auto-payouts.mjs';
import {auditRemainingReceipts} from '../verify-devnet-remaining-financial-receipts.mjs';
import {auditHolderSchedule} from './reward-receipts.mjs';
import {guardRpcFinancialResponse} from '../../server/rpc-financial-integers.mjs';
import {v3BuybackId} from '../../server/v3-buyback-instruction.mjs';

const positive=value=>/^[1-9]\d*$/.test(String(value))&&BigInt(value)>0n;
function signaturesIn(value,found=new Set()){
  if(!value||typeof value!=='object')return found;
  for(const [key,row]of Object.entries(value)){
    if(['signature','settlementSignature','fundingSignature'].includes(key)&&typeof row==='string')found.add(row);
    else if(row&&typeof row==='object')signaturesIn(row,found);
  }
  return found;
}
export function selectFreshNativeLifecycle({before,after,mint,collectionSignature:source}){
  assert.equal(before.cluster,'devnet');assert.equal(after.cluster,'devnet');
  assert.equal(before.programId,after.programId);assert.equal(before.approvedHash,after.approvedHash);
  assert(Number.isSafeInteger(before.slot)&&before.slot>0&&Number.isSafeInteger(after.slot)&&after.slot>=before.slot);
  const state=after.state,ledger=after.ledger,collection=state.collections?.[source];
  assert(!before.state?.collections?.[source],'Collection already existed at baseline.');
  assert(collection?.mint===mint&&collection.signature===source&&collection.cluster==='devnet'
    &&collection.programId===after.programId&&collection.scope==='per-mint-v3'
    &&collection.status==='collected'&&collection.onchainVerified===true
    &&Number.isSafeInteger(collection.collectedLamports)&&collection.collectedLamports>0
    &&Number.isSafeInteger(collection.slot)&&collection.slot>before.slot,'A fresh positive finalized collection is required.');
  const settlement=state.v3Settlements?.[source];
  assert(settlement?.status==='finalized'&&settlement.mint===mint&&settlement.collectionSignature===source
    &&settlement.settlementSignature,'The fresh collection must have its own finalized settlement.');
  const funded=bucket=>{
    const row=state[bucket]?.[source];
    assert(row?.mint===mint&&row.collectionSignature===source&&row.status==='finalized'
      &&row.balanceDeltaVerified===true&&positive(row.amount)&&row.signature,`${bucket} requires fresh source-bound positive funding.`);
    return row;
  };
  const operations=funded('v3OperationsPayout'),community=funded('v3CommunityFunding');
  const holderBucket=state.v3HolderRewardFunding?.[source]?'v3HolderRewardFunding':'v3CreatorRewardFunding';
  const holder=funded(holderBucket),poolId=`v3:${source}`,pool=ledger.rewardPools?.[poolId];
  assert(pool?.mint===mint&&pool.status==='assigned'&&pool.balanceDeltaVerified===true
    &&pool.fundingSignature===holder.signature&&positive(pool.amount),'The fresh holder funding must be assigned to a paid schedule.');
  const schedule=ledger.schedules?.[pool.scheduleId];
  const prior=before.ledger?.schedules?.[pool.scheduleId];
  assert(schedule?.kind==='holder'&&schedule.mint===mint&&schedule.status==='paid'
    &&schedule.poolIds?.includes(poolId)&&!before.ledger?.rewardPools?.[poolId]
    &&!prior?.manifest&&!prior?.cycle&&prior?.status!=='paid', 'A newly paid unfrozen holder schedule must consume the fresh pool.');
  assert(Array.isArray(schedule.manifest?.leaves)&&schedule.manifest.leaves.length>0&&schedule.manifest.leaves.length<=32,
    'Fresh QA acceptance is bounded to 1..32 actual recipients.');
  const remainder=String(schedule.remainderAmount??'0');
  assert(/^\d+$/.test(remainder)&&BigInt(remainder)<BigInt(schedule.manifest.leaves.length),
    'Only explicit proportional rounding dust may remain in the holder vault.');
  assert.equal(schedule.poolIds.reduce((sum,id)=>sum+BigInt(ledger.rewardPools[id].amount),0n),
    BigInt(schedule.manifest.totalAmount)+BigInt(remainder),'Every assigned holder lamport must be paid or accounted as rounding dust.');
  const buybacks=Object.entries(state.v3BuybackOrders||{}).filter(([,row])=>row.mint===mint
    &&row.collectionSignature===source&&row.status==='finalized'&&row.signature
    &&positive(row.burnedBaseUnits)&&positive(row.spentLamports));
  assert.equal(buybacks.length,1,'Require one fresh source-specific buyback, with a positive spend and burn.');
  const [buybackKey,buyback]=buybacks[0];
  assert.equal(buyback.programId,after.programId);
  assert.equal(buyback.buybackId,v3BuybackId([source],Number(buyback.round||1)).toString('hex'),
    'The finalized buyback receipt ID must bind the fresh collection.');
  const allocation=settlement.allocationPlan?.protocol?.buybackLamports;
  assert(positive(allocation)&&positive(buyback.maxTotalDebit)
    &&BigInt(buyback.spentLamports)<=BigInt(buyback.maxTotalDebit)
    &&BigInt(buyback.maxTotalDebit)<=BigInt(allocation),'Buyback spending must remain inside the fresh settlement allocation.');
  const signatures=[...new Set([source,settlement.settlementSignature,operations.signature,community.signature,
    holder.signature,buyback.signature,...schedule.manifest.leaves.map(leaf=>schedule.payments?.[leaf.recipient]?.signature)])];
  const old=signaturesIn({state:before.state,ledger:before.ledger});
  for(const signature of signatures)assert(typeof signature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)
    &&!old.has(signature),'A historical or missing receipt cannot establish fresh acceptance.');
  return{collection,settlement,operations,community,holder,holderBucket,poolId,schedule,buyback,buybackKey,signatures};
}

export async function assertFreshTransactions({connection,signatures,baselineSlot}){
  const receipts=[];
  for(const signature of signatures){
    const tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
    assert(tx?.meta?.err===null&&tx.transaction?.signatures?.includes(signature)
      &&Number.isSafeInteger(tx.slot)&&tx.slot>baselineSlot,'Every accepted receipt must independently finalize after the baseline slot.');
    receipts.push({signature,slot:tx.slot});
  }
  return receipts;
}

export async function auditFreshNativeLifecycle({connection,...input}){
  // Share identical finalized reads across the independent production verifiers
  // within this one audit, including shared bitmap batch receipts.
  const original=connection,cached=Object.create(connection),reads=new Map();
  for(const method of ['getTransaction','getAccountInfo','getSignatureStatuses','getParsedTransaction','getGenesisHash'])
    cached[method]=(...args)=>{const key=method+JSON.stringify(args);if(!reads.has(key))reads.set(key,original[method](...args));return reads.get(key);};
  connection=cached;
  const selected=selectFreshNativeLifecycle(input),{after,mint,collectionSignature:source,before}=input;
  const {state,ledger,programId,approvedHash}=after;
  const transactions=await assertFreshTransactions({connection,signatures:selected.signatures,baselineSlot:before.slot});
  const settlement=await verifyRecordedV3Settlements({connection,programId,approvedHash,state:{...state,
    collections:{[source]:selected.collection},v3Settlements:{[source]:selected.settlement}}});
  assert.equal(settlement.verified,true,'Fresh collection and settlement chain proofs must verify.');
  const authority=state.launches?.[mint]?.pumpFeeRoute?.initialAuthority;
  const verifier=createAutomaticPayoutVerifier({connection,programId,approvedHash,authority});
  const payments=[];
  for(const [kind,row]of [['operations',selected.operations],['community',selected.community]])
    payments.push(await verifier.verifyAutomaticPayout({kind,mint,source,recipient:row.recipient,signature:row.signature},{state,rewardState:ledger}));
  const holder=await auditHolderSchedule({connection,programId,authority,schedule:selected.schedule});
  for(const leaf of selected.schedule.manifest.leaves)
    payments.push(await verifier.verifyAutomaticPayout({kind:'holder',mint,scheduleId:selected.schedule.id,
      recipient:leaf.recipient,signature:selected.schedule.payments[leaf.recipient].signature},{state,rewardState:ledger}));
  const financial=await auditRemainingReceipts({connection,programId,approvedHash,ledger:{},protocolSample:1,
    state:{...state,adminAudit:{},adminWithdrawalIntents:{},v3AgencyExecutions:{},
      v3OperationsPayout:{[source]:selected.operations},v3CommunityFunding:{[source]:selected.community},
      v3BuybackOrders:{[selected.buybackKey]:selected.buyback}}});
  assert.equal(financial.unverifiedCount,0,'Fresh operations/community/buyback chain proofs must verify.');
  assert.equal(financial.results.length,3);
  return{schemaVersion:1,accepted:true,scope:'one-fresh-native-collection-holder-operations-community-buyback',
    checkedAt:new Date().toISOString(),mint,collectionSignature:source,baselineSlot:before.slot,
    transactions,settlement,holder,payments,financial,transactionsSigned:0,transactionsSubmitted:0};
}

async function main(args){
  const[baseline,completed,mint,collectionSignature,rpcFile,output,...extra]=args;
  assert(baseline&&completed&&mint&&collectionSignature&&rpcFile&&output&&!extra.length,
    'Usage: fresh-native-lifecycle.mjs BEFORE.json AFTER.json MINT COLLECTION_SIGNATURE RPC_URL_FILE NEW_REPORT.json');
  const before=JSON.parse(await readFile(baseline,'utf8')),after=JSON.parse(await readFile(completed,'utf8'));
  const deadline=AbortSignal.timeout(300000);
  const connection=new Connection((await readFile(rpcFile,'utf8')).trim(),{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(url,options)=>guardRpcFinancialResponse(fetch,url,{...options,signal:AbortSignal.any([deadline,AbortSignal.timeout(15000)])})});
  const report=await auditFreshNativeLifecycle({connection,before,after,mint,collectionSignature});
  await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({accepted:true,output:resolve(output),mint,collectionSignature,transactionsSigned:0,transactionsSubmitted:0}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({accepted:false,
    reason:String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300)}));process.exitCode=1;});
