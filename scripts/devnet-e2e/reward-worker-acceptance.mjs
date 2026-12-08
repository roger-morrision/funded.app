// Harness controls only. Offline tests of these controls are not live evidence.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';

export const DEVNET_USDC='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const BITMAP_PROBE_RECIPIENTS=Object.freeze(['CmhmRtKYExJC76R5nsPV9ovPYacoEQFEL7VhaKRZmLy2','7ngaVZdeipr6uZy2inh267PjZLLYFuAfsPoTRZixjJMk']);
export const bitmapProbe=spec=>spec.executionMode==='default-bitmap-batch';
export function bitmapMissingAtas(spec){
  if(!bitmapProbe(spec)||spec.asset!=='USDC')return 0;
  const rows=spec.recipientPreflight;
  assert(Array.isArray(rows)&&rows.length===2&&rows.every((row,index)=>row.recipient===spec.recipients[index]&&typeof row.ataExists==='boolean'),'Retained canonical ATA presence is required.');
  const missing=rows.filter(row=>!row.ataExists);
  assert(missing.length<=1&&missing.every(row=>row.recipient===BITMAP_PROBE_RECIPIENTS[1]),'Only the one approved missing recipient ATA may be funded.');
  return missing.length;
}
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export const SETUP_ACCOUNT_BYTES=Object.freeze({initialize_reward_vault:73,initialize_reward_reserve:81,
  create_reward_cycle:174,create_reward_cycle_token:174,create_bitmap_cycle:179,create_bitmap_cycle_token:179});
export function setupInstructionRent(name,budget){
  const bytes=SETUP_ACCOUNT_BYTES[name];assert(bytes,'Unapproved setup instruction.');
  const rent=budget.rents.find(row=>row.bytes===bytes)?.lamports;
  assert(Number.isSafeInteger(rent)&&rent>0,'The setup account rent quote is missing.');return rent;
}
export const probeSetupRentCosts=spec=>new Map(['initialize_reward_vault','initialize_reward_reserve',
  (bitmapProbe(spec)?'create_bitmap_cycle':'create_reward_cycle')+(spec.asset==='USDC'?'_token':'')]
  .map(name=>[sha256('global:'+name).slice(0,16),setupInstructionRent(name,spec.budget)]));
export function requireProbeSpec(spec){
  assert(spec?.version===1&&spec.cluster==='devnet','Only version-1 Devnet probes are allowed.');
  assert(/^[a-f0-9]{24}$/.test(spec.runId),'An isolated random run ID is required.');
  assert(['SOL','USDC'].includes(spec.asset),'Only SOL or actual Devnet USDC is approved.');
  assert(spec.executionMode===undefined||bitmapProbe(spec),'Unknown probe execution mode.');
  assert(/^[a-f0-9]{64}$/.test(spec.programDataSha256),'Pinned program data hash required.');
  const addresses=['authority','programId','mint','recipient'].map(k=>new PublicKey(spec[k]).toBase58());
  assert.equal(new Set(addresses).size,addresses.length,'Probe public addresses must be distinct.');
  if(bitmapProbe(spec)){
    assert.deepEqual(spec.recipients,BITMAP_PROBE_RECIPIENTS,'Only the exact approved existing controlled recipients may receive this probe.');
    assert.equal(spec.recipient,spec.recipients[0]);
    assert(!spec.recipients.some(value=>addresses.slice(0,3).includes(value)),'Probe roles must be distinct.');
    assert.equal(spec.amount,spec.asset==='SOL'?'1000000':'2','Require the approved two-leaf total.');
    if(spec.asset==='USDC')assert.equal(spec.usdcMint,DEVNET_USDC,'Only actual Devnet USDC may fund the bitmap probe.');
  }
  assert(/^[1-9]\d*$/.test(spec.amount)&&BigInt(spec.amount)<=1000000n,'Payout exceeds the approved amount.');
  if(spec.asset==='SOL')assert.equal(spec.amount,'1000000','SOL recipient must receive the native rent minimum.');
  assert(/^[1-9]\d*$/.test(spec.maximumAuthorityDebitLamports),'Numeric probe budget required.');
  assert(BigInt(spec.maximumAuthorityDebitLamports)<=(spec.asset==='SOL'?12000000n:20000000n),'Probe exceeds approved budget.');
  return spec;
}
export async function quoteProbeBudget(connection,input){
  const spec=requireProbeSpec(input),sizes=bitmapProbe(spec)?[73,81,179,...(spec.asset==='USDC'?Array(1+bitmapMissingAtas(spec)).fill(165):[])]:[73,81,174,100,...(spec.asset==='USDC'?[165,165]:[])];
  const rents=await Promise.all(sizes.map(n=>connection.getMinimumBalanceForRentExemption(n,'finalized')));
  assert(rents.every(n=>Number.isSafeInteger(n)&&n>0),'Verified rent quotes required.');
  const maximumTransactions=5,maximumFeePerTransactionLamports=10000;
  const total=rents.reduce((a,b)=>a+BigInt(b),0n)+50000n+(spec.asset==='SOL'?BigInt(spec.amount):0n);
  assert(total<=BigInt(spec.maximumAuthorityDebitLamports),'Quoted rent, fees and funding exceed probe budget.');
  const balance=await connection.getBalance(new PublicKey(spec.authority),'finalized');
  assert(Number.isSafeInteger(balance)&&BigInt(balance)-BigInt(spec.maximumAuthorityDebitLamports)>=3000000000n,
    'Probe must preserve the authority protected 3 SOL reserve.');
  return {maximumAuthorityDebitLamports:String(total),approvedCapLamports:spec.maximumAuthorityDebitLamports,
    maximumTransactions,maximumFeePerTransactionLamports,rents:sizes.map((bytes,i)=>({bytes,lamports:rents[i]})),
    authorityBalanceLamports:String(balance),tokenDebitUnits:spec.asset==='USDC'?spec.amount:'0'};
}
export function probePayoutMaximumDebit(spec){
  const rent=bytes=>spec.budget.rents.find(row=>row.bytes===bytes)?.lamports||0;
  return spec.budget.maximumFeePerTransactionLamports+(bitmapProbe(spec)?bitmapMissingAtas(spec)*rent(165):rent(100)+(spec.asset==='USDC'?rent(165):0));
}
export const attemptIdentity=attempt=>({signature:attempt.signature,messageHash:attempt.messageHash,
  wireSha256:sha256(Buffer.from(attempt.transactionBase64,'base64'))});

export function bitmapProbeAttempt(plan){
  const rows=plan.bitmapPayoutAttempts;
  assert(rows&&typeof rows==='object'&&!Array.isArray(rows)&&Object.keys(rows).length===1,'One real production bitmap attempt must exist.');
  const[[id,attempt]]=Object.entries(rows);
  assert(attempt?.version===1&&attempt.mode==='bitmap'&&attempt.messageHash===id&&['prepared','verified'].includes(attempt.state));
  assert.deepEqual(attempt.leaves,plan.manifest.leaves,'The production batch must bind the entire exact frozen two-leaf group.');
  assert.equal(attempt.leaves.length,2);assert.deepEqual(Object.keys(plan.payoutAttempts||{}).sort(),attempt.leaves.map(row=>row.recipient).sort());
  for(const leaf of attempt.leaves){const ref=plan.payoutAttempts[leaf.recipient];
    assert(ref.version===2&&ref.mode==='bitmap'&&ref.batchId===id&&ref.messageHash===id&&ref.signature===attempt.signature&&ref.state===attempt.state,
      'Every bitmap member must retain its original production wire reference.');}
  return attempt;
}
export function guardBitmapPayoutBroadcast({store,planId,manifest,verify,broadcast}){
  let sends=0;
  return async(wire,options)=>{
    assert.equal(sends,0,'Probe permits only one broadcast.');
    const plan=(await store.read()).schedules?.[planId],attempt=bitmapProbeAttempt(plan);
    assert.deepEqual(plan.manifest,manifest,'The transport group differs from the retained public manifest.');
    assert(attempt.state==='prepared'&&Buffer.from(attempt.transactionBase64,'base64').equals(Buffer.from(wire)),
      'Bitmap transport requires the actual production durable signed wire.');
    await verify(attempt,plan);sends++;const signature=await broadcast(wire,options);assert.equal(signature,attempt.signature);return signature;
  };
}

export function guardPayoutBroadcast({store,planId,recipient,verify,broadcast}){
  let sends=0;
  return async(wire,options)=>{
    assert.equal(sends,0,'Probe permits only one broadcast.');
    const plan=(await store.read()).schedules?.[planId],attempt=plan?.payoutAttempts?.[recipient];
    assert(attempt?.state==='prepared'&&Buffer.from(attempt.transactionBase64,'base64').equals(Buffer.from(wire)),
      'Payout transport requires the exact durable signed wire.');
    await verify(attempt,plan);sends++;
    const signature=await broadcast(wire,options);
    assert.equal(signature,attempt.signature,'RPC acknowledged a different signature.');
    return signature;
  };
}
