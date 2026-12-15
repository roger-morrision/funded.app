import {isDeepStrictEqual as same} from 'node:util';
import {pairedFundingRentCovered} from './paired-claim-costs.mjs';
// signing.consumed seals the economic reservation, not a signer call. A new
// community row explicitly starts with an empty append-only invocation list.
// Older rows without that marker stay recovery-only even if no wire is visible.
export function communitySignerUninvoked(row){
 return row?.request?.family==='community'&&row.revision===1&&row.signing?.consumed===true
  &&row.signing.messageHash===row.messageHash&&Array.isArray(row.signerInvocations)&&row.signerInvocations.length===0
  &&Array.isArray(row.requiredSigners)&&row.requiredSigners.length===1
  &&Array.isArray(row.walletContributions)&&row.walletContributions.length===0
  &&!Object.hasOwn(row,'contributions')&&!Object.hasOwn(row,'original')
  &&!Object.hasOwn(row,'transport')&&!Object.hasOwn(row,'terminal');
}

// Rechecked under the payer lock before any physical signer invocation.
export function pairedSignerUninvoked(row){
 const r=row?.request,i=r?.adapter?.input?.intent;
 return r?.family==='paired'&&r.phase==='funding'&&r.adapter?.kind==='paired-phase-v1'&&Boolean(i)
  &&['creator','referral'].includes(i.kind)&&r.authority===i.authority&&row.revision===1&&row.signing?.consumed===true
  &&row.signing.messageHash===row.messageHash&&Array.isArray(row.signerInvocations)&&row.signerInvocations.length===0
  &&same(row.requiredSigners,[i.wallet,i.authority])&&Array.isArray(row.walletContributions)&&row.walletContributions.length===1
  &&row.walletContributions[0]?.publicKey===i.wallet
  &&!['contributions','original','transport','terminal'].some(k=>Object.hasOwn(row,k))
  &&pairedFundingRentCovered(r.adapter.input);
}
