import assert from 'node:assert/strict';
import {FlowBlockedError,FlowScheduledError} from './flow.mjs';
import {loadFinalizedV3PumpCollection} from '../../server/v3-finalized-collection.mjs';
import {loadFinalizedV3Settlement} from '../../server/v3-settlement-proof.mjs';
import {v3AllocationPlan} from '../../server/v3-allocation-plan.mjs';

// The public receiver cards omit the agency budget and retained rounding carry.
// Recompute obligations from actual finalized collection/settlement proofs,
// rather than treating the sum of those cards as the collected amount.
export async function reconcileActivitySettlements(ctx,mint,activity,{
  collectionProof=loadFinalizedV3PumpCollection,settlementProof=loadFinalizedV3Settlement,
}={}) {
  const launch=ctx.state.launch?.registered;
  if(launch?.mint!==mint||launch.cluster!=='devnet')
    throw new FlowBlockedError('Exact registered Devnet launch policy is required for settlement reconciliation.');
  const sources=activity.collections||[],rows=activity.overview?.collections||[];
  if(!sources.length)throw new FlowScheduledError('No source collection is recorded yet.');
  assert.equal(new Set(sources.map(row=>row.signature)).size,sources.length,'Duplicate source collection');
  const summary={collected:0n,allocated:0n,agency:0n,categoryCarry:0n,directedCarry:0n,signatures:[]};
  for(const source of sources){
    const matches=rows.filter(row=>row.signature===source.signature);
    assert(matches.length<=1,'Duplicate settlement row');
    const row=matches[0],recorded=row?.allocationPlan;
    if(row?.settlement!=='finalized'||!recorded?.settlementSignature)
      throw new FlowScheduledError('Settlement not finalized yet; re-check fee-activity later.');
    assert.equal(recorded.sourceCollectionSignature,source.signature);
    assert.equal(recorded.mint,mint);assert.equal(recorded.programId,ctx.config.programId);
    assert.equal(recorded.grossLamports,String(source.collectedLamports));
    const collection=await collectionProof({connection:ctx.chain.connection,signature:source.signature,
      programId:ctx.config.programId,mint,launch,cluster:'devnet'});
    assert(collection&&collection.signature===source.signature,'Finalized collection proof unavailable');
    assert.equal(collection.expectedLamports.toString(),recorded.grossLamports);
    const proof=await settlementProof({connection:ctx.chain.connection,signature:recorded.settlementSignature,
      programId:ctx.config.programId,mint,authority:launch.pumpFeeRoute.initialAuthority,
      creator:launch.creatorWallet,claimId:collection.claimId,expectedLamports:collection.expectedLamports,
      split:launch.pumpFeeRoute.protocolSplit,includePosition:true,cluster:'devnet'});
    assert(proof&&proof.signature===recorded.settlementSignature,'Finalized settlement proof unavailable');
    if(recorded.allocationVersion===2)assert(proof.position,'Cumulative settlement position unavailable');
    const expected=v3AllocationPlan({launch,cluster:'devnet',settlement:{...proof,
      programId:ctx.config.programId,collectionSignature:source.signature,settlementSignature:proof.signature}});
    assert.deepEqual(recorded,expected,'Recorded allocation differs from finalized category proof');
    const categories=proof.categoryLamports.reduce((sum,n)=>sum+BigInt(n),0n);
    const directed=Object.entries(expected.creatorDirected).filter(([key])=>key.endsWith('Lamports')).reduce((sum,[,n])=>sum+BigInt(n),0n);
    summary.collected+=collection.expectedLamports;summary.allocated+=categories;
    summary.agency+=BigInt(expected.agency?.amountLamports||0);
    summary.categoryCarry+=collection.expectedLamports-categories;
    summary.directedCarry+=BigInt(expected.creatorPoolLamports)-directed;
    summary.signatures.push({collection:source.signature,settlement:proof.signature});
  }
  return Object.fromEntries(Object.entries(summary).map(([key,value])=>[key,typeof value==='bigint'?String(value):value]));
}
