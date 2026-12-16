import {createHash} from 'node:crypto';

// A combined creator-wallet or referral claim pays several collections of one
// token in a single on-chain disbursement. The program only needs a fresh
// withdrawal id and an amount within the category ceilings, so one id covers the
// members. Each member keeps its own ledger row with the shared signature and a
// `batch` record naming every member and the transferred total.
export const MAX_RECIPIENT_BATCH=10;

export const batchWithdrawalId=(kind,settlementSignatures)=>createHash('sha256')
  .update(`funded.v3.${kind}-batch.v1:${[...settlementSignatures].sort().join(',')}`).digest();

// A batch record must be internally consistent and list this member.
export function validBatchRow(row,source){
  const batch=row?.batch;
  if(!batch||!/^[a-f0-9]{64}$/.test(String(batch.withdrawalId||''))||!Array.isArray(batch.sources)||batch.sources.length<2)return false;
  let total=0n;
  const seen=new Set();
  for(const item of batch.sources){
    if(!item||typeof item.source!=='string'||!item.source||seen.has(item.source)||!/^[1-9]\d*$/.test(String(item.amount)))return false;
    seen.add(item.source);
    total+=BigInt(item.amount);
  }
  const mine=batch.sources.find(item=>item.source===source);
  return /^[1-9]\d*$/.test(String(batch.totalAmount))&&String(total)===String(batch.totalAmount)&&Boolean(mine)&&mine.amount===row.amount;
}

// Collection rows describe shares; public receipt rows describe one actual
// transaction/recipient transfer. Never let completion order choose a share.
export function paymentReceiptLamports(row,proof){
  if(proof?.amount!==String(row.amount))return null;
  const amount=row.batch?validBatchRow(row,row.collectionSignature)
    &&proof.batchTotalAmount===row.batch.totalAmount?proof.batchTotalAmount:null
    :proof.batchTotalAmount===undefined?proof.amount:null;
  if(!/^[1-9]\d*$/.test(String(amount))||BigInt(amount)>BigInt(Number.MAX_SAFE_INTEGER))return null;
  return Number(amount);
}

// Load a payout proof for one ledger row. Rows from a combined payout are checked
// against the combined withdrawal and total, then shown with their own share so
// callers' per-collection amount checks keep working.
export async function loadRowFunding(loadFunding,row,params,source){
  if(!row?.batch)return loadFunding(params);
  if(!validBatchRow(row,source))return null;
  const total=BigInt(row.batch.totalAmount);
  // A holder-reward batch moves its whole total to the vault as the holder share.
  const holderAmount=params.holderAmount!==undefined&&BigInt(params.holderAmount)===BigInt(params.amount)&&total!==BigInt(params.amount)?total:params.holderAmount;
  const proof=await loadFunding({...params,withdrawalId:Buffer.from(row.batch.withdrawalId,'hex'),
    amount:total,...(holderAmount===undefined?{}:{holderAmount})});
  if(!proof||proof.amount!==String(row.batch.totalAmount))return null;
  return {...proof,amount:String(params.amount),batchTotalAmount:proof.amount};
}
