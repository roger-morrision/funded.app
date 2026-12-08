import {PublicKey} from '@solana/web3.js';
import {enforceCommunityMintBudget,bindCommunityMintMaximum} from './community-mint-budget.mjs';
const BUCKET='communityExecutions',META='__payer_reservations_v1';
const MAX_FEE=100000n,MAX_RENT=10000000n,LEGACY_BOUND=MAX_FEE+MAX_RENT;
const copy=value=>structuredClone(value);
const positiveSlot=value=>Number.isSafeInteger(value)&&value>0;
function metadata(state){
  if(Object.hasOwn(state,BUCKET)&&(!state[BUCKET]||typeof state[BUCKET]!=='object'||Array.isArray(state[BUCKET])))throw Error('Community payer journal container is invalid.');
  const value=Object.hasOwn(state[BUCKET]||{},META)?state[BUCKET][META]:{version:1,revision:0,balanceSlotFloor:0};
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||!Number.isSafeInteger(value.revision)||value.revision<0||value.revision>=Number.MAX_SAFE_INTEGER
    ||!Number.isSafeInteger(value.balanceSlotFloor)||value.balanceSlotFloor<0)throw Error('Community payer reservation metadata is invalid.');
  return value;
}
function advance(state,slot=0){
  const before=metadata(state);
  (state[BUCKET]||={})[META]={version:1,revision:before.revision+1,balanceSlotFloor:Math.max(before.balanceSlotFloor,slot)};
}
function quoteTotal(quote){
  if(!/^(0|[1-9]\d*)$/.test(String(quote?.totalLamports)))throw Error('Community debit reservation is invalid.');
  const total=BigInt(quote.totalLamports);
  if(quote.kind==='legacy-conservative-v1'){
    if(total!==LEGACY_BOUND||quote.feeLamports!==undefined||quote.rentLamports!==undefined)throw Error('Legacy community liability is invalid.');
  }else if(quote.kind==='fee-rent-v1'){
    if(!/^(0|[1-9]\d*)$/.test(String(quote.feeLamports))||!/^(0|[1-9]\d*)$/.test(String(quote.rentLamports))
      ||BigInt(quote.feeLamports)>MAX_FEE||BigInt(quote.rentLamports)>MAX_RENT
      ||total!==BigInt(quote.feeLamports)+BigInt(quote.rentLamports))throw Error('Community debit quote exceeds its bounded fee or rent.');
  }else throw Error('Community debit reservation kind is invalid.');
  return total;
}
function releasedSlot(row){
  if(row.status==='finalized'&&row.proof?.signature===row.signature&&row.proof.finalized===true
    &&row.proof.balanceDeltaVerified===true&&positiveSlot(row.proof.slot))return row.proof.slot;
  if(row.status==='failed-finalized'&&positiveSlot(row.failedSlot))return row.failedSlot;
  return 0;
}
function liability(row,at){
  if(row.signature){
    if(releasedSlot(row))return 0n;
    // Historical trusted open/pay builders used three 512-byte rents at most.
    // This is a conservative liability, never a fabricated historical quote.
    return row.debitReservation?quoteTotal(row.debitReservation):LEGACY_BOUND;
  }
  if(row.debitReservation&&row.leaseUntil>at)return quoteTotal(row.debitReservation);
  return 0n;
}
function payerRows(state,payer){
  return Object.entries(state[BUCKET]||{}).filter(([key,row])=>key.startsWith('community:')&&row
    &&(!row.intent?.authority||row.intent.authority===payer));
}

export function boundedCommunityDebit(fee,rent,token){
  if(!Number.isSafeInteger(fee)||fee<0||BigInt(fee)>MAX_FEE||!/^(0|[1-9]\d*)$/.test(String(rent))||BigInt(rent)>MAX_RENT)
    throw Error('An exact bounded community fee and rent quote is required.');
  return{kind:'fee-rent-v1',feeLamports:String(fee),rentLamports:String(rent),totalLamports:String(BigInt(fee)+BigInt(rent)),token};
}

// A proof releases money only with an authoritative finalized slot. Every later
// balance must be at least that new bank, including across RPC backend changes.
export function releaseCommunityReservation(state,row,{slot=0,unlanded=false,at=Date.now()}={}){
  if(!unlanded&&!positiveSlot(slot))return;
  const held=liability(row,at),hadQuote=Boolean(row.debitReservation);
  delete row.debitReservation;
  if(held>0n||hadQuote||slot>metadata(state).balanceSlotFloor)advance(state,slot);
}

export function createCommunityPayerReservations({store,connection,key,payer,intentHash,token,now,reserveLamports,lookupOnly}){
  async function releaseUnsigned(){
    await store.update(state=>{
      const row=state[BUCKET]?.[key];
      if(row?.token!==token||row.signature||row.status==='expired-unsigned')return;
      releaseCommunityReservation(state,row,{unlanded:true,at:now()});
      row.leaseUntil=0;row.status='preparation-cancelled';
    });
  }
  async function reserve({quote,signature}={}){
    for(let retry=0;retry<4;retry++){
      if(lookupOnly())return null;
      const before=await store.read(),revision=metadata(before).revision;
      const floor=Math.max(metadata(before).balanceSlotFloor,...payerRows(before,payer).map(([,row])=>releasedSlot(row)));
      const balance=await connection.getBalanceAndContext(new PublicKey(payer),
        {commitment:'finalized',minContextSlot:floor});
      if(!positiveSlot(balance?.context?.slot)||balance.context.slot<floor||!Number.isSafeInteger(balance.value)||balance.value<0)
        throw Error('Community payer reserve balance bank is stale or invalid.');
      if(lookupOnly())return null;
      const result=await store.update(state=>{
        if(metadata(state).revision!==revision)return{retry:true};
        const rows=payerRows(state,payer);
        if(rows.some(([,row])=>releasedSlot(row)>balance.context.slot))return{retry:true};
        const active=state[BUCKET]?.[key];
        if(!active||active.intentHash!==intentHash)return null;
        if(signature){if(active.signature!==signature||releasedSlot(active))return null;}
        else if(active.signature||active.token!==token||active.leaseUntil<=now())return null;
        const reservation=active.debitReservation||quote||{kind:'legacy-conservative-v1',totalLamports:String(LEGACY_BOUND)};
        const total=quoteTotal(reservation),other=rows.filter(([rowKey])=>rowKey!==key).reduce((sum,[,row])=>sum+liability(row,now()),0n);
        if(enforceCommunityMintBudget({state,key,intent:active.intent,total,now:now()})){
          bindCommunityMintMaximum(active,reservation);
        }
        if(BigInt(balance.value)-other-total<BigInt(reserveLamports))throw Error('Community execution would breach the protected payer reserve including pending liabilities.');
        if(!active.debitReservation){active.debitReservation=copy(reservation);advance(state);}
        return{row:copy(active)};
      });
      if(result?.retry)continue;
      return result?.row||null;
    }
    throw Error('Community payer reserve changed during its bounded quote retries.');
  }
  return{reserve,releaseUnsigned};
}
