// Direct Standard SOL claims have no reward-vault or scheduler intermediary.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction} from '@solana/web3.js';
import {SOL_ASSET_MINT} from '../reward-merkle.js';
import {v3ReferralEntitlement} from './v3-referral-entitlement.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {buildV3PolicyApproval,buildV3PolicyDisbursement} from './v3-policy-builders.mjs';

export const directAdapter='v3-direct-disbursement-sol';
export const isDirectCategory=kind=>['operations','creator-wallet','referral-1','referral-2','referral-3'].includes(kind);
export function requireDirectFlags(env,kind){
  assert(isDirectCategory(kind));
  if(kind==='operations')assert(env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED==='true'&&env.FUNDED_V3_OPERATIONS_PAYOUT_ENABLED==='true');
  else assert(env[kind==='creator-wallet'?'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED':'FUNDED_V3_REFERRAL_PAYOUT_ENABLED']==='true');
}
export function directLedger(kind,signature){
  assert(isDirectCategory(kind));
  if(kind==='creator-wallet')return{ledger:'v3CreatorWalletPayout',id:signature};
  if(kind==='operations')return{ledger:'v3OperationsPayout',id:signature};
  const level=Number(kind.at(-1));
  return{ledger:'v3ReferralPayouts',id:signature+':'+level,level};
}
export function directAllocation({launch,settlement,plan,recipients,kind,authority}){
  const {level}=directLedger(kind,settlement.collectionSignature);
  let category,recipient,amount;
  if(level){
    const entitlement=v3ReferralEntitlement({settlement,plan,level});
    assert(entitlement&&entitlement.recipient===recipients[level],'This level has no frozen funded referral entitlement.');
    ({amount,recipient}=entitlement);category=level+1;
  }else if(kind==='operations'){
    category=1;recipient=recipients[0];amount=plan.protocol.operationsLamports;
  }else{
    category=0;recipient=launch.creatorWallet;amount=plan.creatorDirected.walletLamports;
  }
  assert(typeof amount==='string'&&/^[1-9]\d{0,19}$/.test(amount)&&BigInt(amount)<=0xffffffffffffffffn);
  assert(typeof recipient==='string'&&String(new PublicKey(recipient))===recipient&&recipient!==authority
    &&recipient!==String(PublicKey.default)&&(!category||recipient!==launch.creatorWallet));
  return{kind,asset:SOL_ASSET_MINT,decimals:9,category,beneficiary:category?category+2:0,amount,holderAmount:'0',recipient,
    withdrawalId:v3DisbursementId(kind,settlement.settlementSignature).toString('hex')};
}

export function buildDirectMessage(d,terms,blockhash){
  const a=d.allocation;assert(isDirectCategory(a.kind)&&terms.split?.agencyPercent!==undefined);
  const input={programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,withdrawalId:Buffer.from(a.withdrawalId,'hex'),
    category:a.category,beneficiary:a.beneficiary,amount:BigInt(a.amount),recipient:a.recipient,split:terms.split,auto:true};
  const approval=a.category?buildV3PolicyApproval(input):null,built=buildV3PolicyDisbursement({...input,holderAmount:0n});
  const wallet=a.kind==='operations'?null:a.recipient;
  const transaction=new Transaction({feePayer:new PublicKey(wallet||d.authority),recentBlockhash:blockhash});
  if(approval)transaction.add(approval.instruction);
  transaction.add(built.instruction);
  return{transaction,built,approval,wallet};
}

// Both wires must have gone through decodeCustodyWire, which authenticates each present signature.
export function validateDirectWallet(unsigned,signed,wallet){
  assert(unsigned.signatures.length===0&&unsigned.requiredSigners.length===2&&unsigned.requiredSigners[0]===wallet
    &&signed.message.equals(unsigned.message)&&same(signed.requiredSigners,unsigned.requiredSigners)
    &&signed.signatures.length===1&&signed.signatures[0].publicKey===wallet,'The exact earning-wallet signature is required first.');
}
