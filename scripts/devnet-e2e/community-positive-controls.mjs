import assert from 'node:assert/strict';
const amount=value=>{assert(Number.isSafeInteger(value)&&value>=0,'Exact nonnegative safe lamports required.');return BigInt(value);};
const sum=values=>values.reduce((total,value)=>total+amount(value),0n);
// These are acceptance gates, not permission to sign or a production signer.
export function graduationBudget({funderBalance,buyMax,appFee,setup,migration,network}){
 const funding=398000000n,total=sum([buyMax,appFee,setup,migration,network]);
 assert(amount(migration)<=20000000n,'Post-completion migration cost must fit the separate 20m gate.');
 assert(total<=funding,'All graduator debits must fit the one-time funding.');
 assert(amount(funderBalance)-funding-10000n>1137000000n,'Protect the funder floor including transfer fees.');
 return {fundingLamports:String(funding),maximumDebitLamports:String(total),unallocatedLamports:String(funding-total)};
}
export function migrationBudget({complete,poolAbsent,simulationError,payerBefore,payerAfter,fee,wireBytes}){
 assert.equal(complete,true,'Only the real completed curve can pass the migration gate.');assert.equal(poolAbsent,true,'Existing pool/no-op migration is not fresh proof.');
 assert.equal(simulationError,null,'A successful actual post-completion simulation is required.');
 assert(Number.isSafeInteger(wireBytes)&&wireBytes>0&&wireBytes<=1232);
 const debit=amount(payerBefore)-amount(payerAfter);assert(debit>=amount(fee)&&debit<=20000000n,'Actual simulated payer debit including fee must fit 20m.');
 return {payerDebitLamports:String(debit),networkFeeLamports:String(fee)};
}
export function deliveryBudget({leafCount,missingAtas,ataRent,paymentRent,openingRent,approvalRent,fee,authorityBalance,authorityPending,
 durableAuthority,durableApproval,perMintCapEnforced,ownerApprovalAuthorized}){
 assert(Number.isSafeInteger(leafCount)&&leafCount>0&&Number.isSafeInteger(missingAtas)&&missingAtas>=0&&missingAtas<=leafCount);
 assert(durableAuthority===true&&durableApproval===true,'Every signer must persist exact wire before broadcast.');
 assert(perMintCapEnforced===true,'A reviewed presign cumulative cap is required, not an observer.');
 assert(ownerApprovalAuthorized===true,'The separate snapshot owner approval needs explicit bounded authorization.');
 const authority=amount(openingRent)+BigInt(missingAtas)*amount(ataRent)+BigInt(leafCount)*amount(paymentRent)+BigInt(leafCount+1)*amount(fee);
 const approval=amount(approvalRent)+amount(fee);
 assert(authority<=50000000n,'Actual manifest delivery cost exceeds the 50m authority cap.');
 assert(amount(authorityBalance)-amount(authorityPending)-authority>=3000000000n,'Protect authority reserve including other unresolved liabilities.');
 return {leafCount,missingAtas,authorityLamports:String(authority),approvalLamports:String(approval),combinedDeliveryLamports:String(authority+approval)};
}
