import test from 'node:test';
import assert from 'node:assert/strict';
import {holderFunding,creatorRewardHolderLamports,expectedCreatorRewardAmount,holderShareFundedByCombinedRecord}
  from '../server/v3-reward-funding-records.mjs';
import {financialFlowMonitor} from '../server/financial-flow-monitor.mjs';
import {v3FeeReceivers} from '../server/v3-fee-receivers.mjs';

const cd={holderLamports:'10',xLamports:'20',walletLamports:'0'};

test('holder funding prefers the dedicated record and falls back to the combined one', () => {
  assert.equal(holderFunding({v3HolderRewardFunding:{S:{id:'h'}},v3CreatorRewardFunding:{S:{id:'c'}}},'S').id,'h');
  assert.equal(holderFunding({v3CreatorRewardFunding:{S:{id:'c'}}},'S').id,'c');
  assert.equal(holderFunding({},'S'),undefined);
});

test('expected creator-reward amount is X-only for split records and combined for older ones', () => {
  const split={amount:'20',holderAmount:'0'},combinedProtected={amount:'30',holderAmount:'10'},combinedOld={amount:'30'};
  assert.equal(expectedCreatorRewardAmount(split,cd),20n);
  assert.equal(expectedCreatorRewardAmount(combinedProtected,cd),30n);
  assert.equal(expectedCreatorRewardAmount(combinedOld,cd),30n);
  assert.equal(creatorRewardHolderLamports(split,cd),0n);
  assert.equal(creatorRewardHolderLamports(combinedOld,cd),10n);
});

test('only a combined record that moved more than the X share covers holders', () => {
  const at=amount=>({v3CreatorRewardFunding:{S:{amount}}});
  assert.equal(holderShareFundedByCombinedRecord(at('30'),'S',cd),true);
  assert.equal(holderShareFundedByCombinedRecord(at('20'),'S',cd),false);
  assert.equal(holderShareFundedByCombinedRecord({},'S',cd),false);
  assert.equal(holderShareFundedByCombinedRecord(at('30'),'S',{holderLamports:'0',xLamports:'20'}),false);
});

const flowState=(funding)=>({launches:{M:{onchainVerified:true,pumpFeeRoute:{programId:'P'}}},
  collections:{S:{signature:'S',mint:'M',scope:'per-mint-v3',cluster:'devnet',onchainVerified:true,programId:'P'}},
  v3Settlements:{S:{mint:'M',status:'finalized',allocationPlan:{status:'allocated-not-funded',creatorDirected:cd,protocol:{}}}},...funding});
const fin={status:'finalized',balanceDeltaVerified:true,signature:'sig'};
const stage=(state,kind)=>financialFlowMonitor(state,{},{programId:'P'}).flows.find(flow=>flow.kind===kind)?.stage;

test('flow monitor tracks holder and X funding separately', () => {
  const split=flowState({v3HolderRewardFunding:{S:fin}});
  assert.equal(stage(split,'holder'),'funded');
  assert.equal(stage(split,'x'),'awaiting-x-claim');
});

test('flow monitor reads an older combined record as both shares funded', () => {
  const legacy=flowState({v3CreatorRewardFunding:{S:{...fin,amount:'30'}}});
  assert.equal(stage(legacy,'holder'),'funded');
  assert.equal(stage(legacy,'x'),'funded');
});

const launch={creatorWallet:'C',feeDistribution:{creatorDirected:{shares:{},recipients:{xAccount:'@x'}}}};
const receiver=(state,id)=>v3FeeReceivers({collections:[{signature:'S',mint:'M',status:'collected'}],launch,
  state:{v3Settlements:{S:{mint:'M',status:'finalized',collectionSignature:'S',allocationPlan:{creatorDirected:cd,protocol:{}}}},...state}})
  .find(row=>row.id===id);
const rec=extra=>({mint:'M',collectionSignature:'S',status:'finalized',balanceDeltaVerified:true,...extra});

test('fee receivers credit holders from holder funding and X from the X record', () => {
  const state={v3HolderRewardFunding:{S:rec({amount:'10',signature:'h'})}};
  assert.equal(receiver(state,'holders').confirmedPaidLamports,'10');
  assert.equal(receiver(state,'x').confirmedPaidLamports,'0');
  const both={...state,v3CreatorRewardFunding:{S:rec({amount:'20',holderAmount:'0',signature:'x'})}};
  assert.equal(receiver(both,'x').confirmedPaidLamports,'20');
});

test('fee receivers still credit both shares from an older combined record', () => {
  const state={v3CreatorRewardFunding:{S:rec({amount:'30',signature:'c'})}};
  assert.equal(receiver(state,'holders').confirmedPaidLamports,'10');
  assert.equal(receiver(state,'x').confirmedPaidLamports,'20');
});
