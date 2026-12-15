// Pure monetary checks, called only with facts from fixed owned native quotes.
// This module exposes no admission, storage or signing capability constructor.
import assert from 'node:assert/strict';
const amount=v=>{assert(typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v),'Exact custody lamports required.');return BigInt(v);};
export function custodyQuotePayers({authority,native}){
 if(native.family==='reward'&&native.phase==='trade-referral'){
  const claim=native.source.tradeReferral,p=native.policy,q=native.quote;
  assert(p.kind==='trade-referral-claim-v1'&&claim.vault===p.vault&&claim.vault!==authority&&claim.wallet!==p.vault&&claim.wallet===q.feePayer
   &&q.maximumAuthorityDebitLamports==='0'&&amount(q.maximumWalletDebitLamports)===amount(q.networkFeeLamports)+amount(q.walletRentLamports)&&amount(q.networkFeeLamports)>0n
   &&amount(p.minimumVaultLamports)>0n&&amount(claim.amountRaw)>0n);
  return [{payer:p.vault,maximumDebitLamports:claim.tokenProgram?'0':claim.amountRaw,floorLamports:p.minimumVaultLamports,floorComparison:'gte'}];
 }
 if(native.family==='reward'&&native.phase==='collection'){
  const q=native.quote,p=native.policy;
  assert(p.kind==='pump-curve-sol-collection'&&p.keeper!==authority&&typeof p.keeper==='string'&&p.keeper===q.feePayer
    &&/^[a-f0-9]{64}$/.test(p.policySha256)&&amount(p.keeperFloorLamports)>0n&&!native.additionalCustodyPayers
    &&amount(q.networkFeeLamports)>0n&&amount(q.networkFeeLamports)<=5000n&&q.priorityFeeLamports==='0'
    &&q.maximumAuthorityDebitLamports==='0'&&q.maximumWalletDebitLamports==='0'&&q.authorityRentLamports==='0'
    &&q.walletRentLamports==='0'&&Array.isArray(q.rentItems)&&!q.rentItems.length,'Dedicated fee-only keeper policy required.');
  return[{payer:p.keeper,maximumDebitLamports:q.networkFeeLamports,floorLamports:p.keeperFloorLamports,floorComparison:'gte'}];
 }
 assert(native.policy.authorityFloorLamports==='3000000000'&&['gte','gt'].includes(native.policy.authorityFloorComparison),'Fixed protected authority policy required.');
 const primary={payer:authority,maximumDebitLamports:String(amount(native.quote.maximumAuthorityDebitLamports)),floorLamports:'3000000000',floorComparison:native.policy.authorityFloorComparison},payers=[primary];
 for(const additional of native.additionalCustodyPayers||[]){
  assert(native.family==='community'&&native.phase==='approve'&&additional.role==='community-app-owner'&&additional.payer!==authority&&typeof additional.payer==='string'&&amount(additional.maximumDebitLamports)<=2000000n,'Fixed community app-owner payer policy required.');
  payers.push({payer:additional.payer,maximumDebitLamports:additional.maximumDebitLamports,floorLamports:'500000000',floorComparison:'gte'});
 }
 assert(new Set(payers.map(p=>p.payer)).size===payers.length,'Duplicate custody payer liability.');return payers;
}
export function custodyRowPayers(row){return row.payerLiabilities||[{payer:row.authority,maximumDebitLamports:row.maximumAuthorityDebitLamports}];}
export function requireCustodyPayerCompatibility(saved,fresh){
 assert(Array.isArray(saved)&&Array.isArray(fresh)&&saved.length===fresh.length&&new Set(fresh.map(p=>p.payer)).size===fresh.length,'Current custody payer inventory differs.');
 for(const p of fresh){const prior=saved.find(s=>s.payer===p.payer);assert(prior&&prior.floorLamports===p.floorLamports&&prior.floorComparison===p.floorComparison&&amount(p.maximumDebitLamports)<=amount(prior.maximumDebitLamports),'Current custody payer maximum or policy differs.');}
}
export function requireCustodyPayerBudgets({liabilities,balances,metadata,includeNew}){
 for(const row of metadata){
  if(row.family!=='reward'||row.phase!=='collection')continue;
  const payers=row.payerLiabilities;
  assert(Array.isArray(payers)&&payers.length===1&&typeof payers[0].payer==='string'&&payers[0].payer!==row.authority
    &&amount(payers[0].maximumDebitLamports)>0n&&amount(payers[0].maximumDebitLamports)<=5000n
    &&(row.terminalSlot===null||Number.isSafeInteger(row.terminalSlot)&&row.terminalSlot>0),'Complete keeper liability and terminal metadata required.');
 }
 for(const liability of liabilities){
  const bank=balances.find(b=>b.authority===liability.payer);assert(bank&&Number.isSafeInteger(bank.slot)&&bank.slot>0,'Actual contextual custody payer balance required.');
  const related=metadata.filter(r=>custodyRowPayers(r).some(p=>p.payer===liability.payer)),floor=Math.max(0,...related.map(r=>r.terminalSlot||0));assert(bank.slot>=floor,'Fresh custody payer balance must include all native terminal slots.');
  const held=related.filter(r=>r.terminalSlot===null||r.terminalSlot>bank.slot).reduce((n,r)=>n+custodyRowPayers(r).filter(p=>p.payer===liability.payer).reduce((sum,p)=>sum+amount(p.maximumDebitLamports),0n),0n),remaining=amount(bank.lamports)-held-(includeNew?amount(liability.maximumDebitLamports):0n),minimum=amount(liability.floorLamports);
  assert(liability.floorComparison==='gt'?remaining>minimum:liability.floorComparison==='gte'&&remaining>=minimum,'Global custody payer floor unavailable.');
 }
}
export function requireCustodyCommunityMintBudget({request,policy,metadata,maximumDebitLamports}){
 if(request.family!=='community'||request.phase==='approve')return;
 const mint=request.sources[0].mint,related=metadata.filter(r=>r.family==='community'&&r.mint===mint&&r.phase!=='approve'),saved=related.map(r=>r.communityMintBudget).filter(Boolean),budget=policy.communityMintBudget;
 if(!budget){assert(saved.length===0,'Immutable community mint budget cannot disappear.');return;}
 assert(budget.mint===mint&&budget.authority===request.authority&&budget.programId===request.adapter.input.programId&&budget.approvedHash===request.adapter.input.programDataSha256&&/^[a-f0-9]{64}$/.test(budget.configurationHash)&&amount(budget.limitLamports)>0n&&amount(budget.limitLamports)<=50000000n,'Actual immutable community mint budget differs.');
 for(const prior of saved)assert(prior.configurationHash===budget.configurationHash&&prior.limitLamports===budget.limitLamports,'Immutable community mint budget cannot change.');
 const spent=related.reduce((n,r)=>n+amount(r.terminalSlot!==null&&r.actualAuthorityDebitLamports!==null?r.actualAuthorityDebitLamports:r.maximumAuthorityDebitLamports),0n);assert(spent+amount(maximumDebitLamports)<=amount(budget.limitLamports),'Community execution exceeds immutable per-mint debit cap.');
}
export function requireCustodyAgencyPriceBudget({budget,metadata,databaseNow,includeNew=true}){
 if(!budget)return;assert(typeof budget.priceSigner==='string'&&/^[a-f0-9]{64}$/.test(budget.policyHash)&&Number.isSafeInteger(databaseNow)&&databaseNow>0,'Actual fixed price policy principal budget required.');
 const principal=amount(budget.principalLamports),order=amount(budget.maximumOrderLamports),daily=amount(budget.maximumDailyLamports);assert(principal>0n&&order>0n&&order<=1000000000n&&daily>0n&&daily<=5000000000n&&principal<=order,'Native price order principal exceeds its unchanged policy cap.');
 const used=metadata.filter(r=>r.agencyPriceBudget?.priceSigner===budget.priceSigner&&(r.terminalSlot===null||r.reservedAt>databaseNow-86400000)).reduce((n,r)=>n+amount(r.agencyPriceBudget.principalLamports),0n);assert(used+(includeNew?principal:0n)<=daily,'Native price daily principal budget unavailable.');
}
