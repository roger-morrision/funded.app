// Fixed native terms shared by intake and the two private source checks.
// No signing, transport or source capability is created by these helpers.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireOwnedCustodyPreparationRepository,requireOwnedPairedClaimRepository} from './postgres-store.mjs';
import {pairedClaimDigest as hash,requirePairedClaimIntent,requirePairedClaimOriginal} from './paired-claim-intent.mjs';
import {PublicKey} from '@solana/web3.js';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {requirePairedClaimBefore,requirePairedLedgerAccount} from './paired-claim-intent.mjs';
import {quotePairedClaimCosts} from './paired-claim-costs.mjs';
import {requirePairedClaimCurve} from './paired-claim-preparation.mjs';

export function pairedData(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact paired data object required.');
 const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value'in d[k]),'Exact paired data fields required.');
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
export function pairedFundingSelector(value){
 const input=pairedData(value,['schemaVersion','kind','mint','wallet']);
 assert(input.schemaVersion===1&&['creator','referral'].includes(input.kind),'Fixed paired funding kind required.');
 for(const key of [input.mint,input.wallet])assert(typeof key==='string'&&String(new PublicKey(key))===key);
 assert(PublicKey.isOnCurve(new PublicKey(input.wallet).toBytes()));
 return Object.freeze(input);
}
export function requirePairedFundingEnabled(env,kind){
 assert(['creator','referral'].includes(kind)&&env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED==='true'
  &&env[kind==='creator'?'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED':'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED']==='true','Private paired funding is disabled.');
}
export function requirePairedFundingTerms({intent,phase,before}){
 assert(phase==='funding'&&['creator','referral'].includes(intent.kind)&&intent.automationHash,'Finalized paired wallet funding required.');
 const input={intent,phase,before},{get}=requirePairedClaimBefore(input);
 requirePairedClaimCurve(get(String(bondingCurvePda(new PublicKey(intent.mint)))),intent);
 const {ledger,ceilings}=requirePairedLedgerAccount(get(intent.addresses.ledger),intent,get(intent.policyAddress));
 const total=ledger.paid[intent.category],available=total-ledger.withdrawn[intent.category];
 const owed=intent.kind==='creator'?ceilings[0]-ledger.released[0]:available;
 assert(owed>0n&&owed<=available&&owed===BigInt(intent.amountUnits),'Whole fixed paired entitlement required.');
 assert(intent.sourceMembership.reduce((n,s)=>n+BigInt(s.amountUnits),0n)===total,'Complete paired category backing required.');
 return quotePairedClaimCosts(input);
}

export async function readPairedFundingFee(connection,message,minimum,expected){
 const fee=await connection.getFeeForMessage(message,'finalized');
 assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=minimum&&Number.isSafeInteger(fee.value)&&fee.value>0&&String(fee.value)===expected,'Exact finalized paired network fee required.');
 return fee;
}

export function pairedReservationScope(row){
 const {authority,genesisHash}=row.binding;
 return{authority,genesisHash,reservationId:hash({domain:'custody-original-v1',authority,genesisHash,messageHash:row.messageHash})};
}

// Re-open the sealed wallet-only writer. The paired journal and the global
// custody journal must point at this same private archive across every restart.
export async function readPairedFundingArchive(store,claim,preparationId){
 const {row,partials}=await requireOwnedCustodyPreparationRepository(store).read({preparationId});
 const {intent}=claim,funding=claim.phases.funding,{intentHash}=requirePairedClaimIntent(intent);
 assert(row&&row.preparationId===preparationId&&row.kind==='paired-'+intent.kind+'-funding'&&row.pairedIntentId===intentHash
  &&claim.intentId===intentHash&&claim.intentHash===intentHash&&claim.generationId===intent.generationId&&funding.messageHash===row.messageHash);
 const request=row.request;
 assert(hash(request)===row.requestHash&&hash({domain:'custody-paired-wallet-preparation-v1',requestHash:row.requestHash})===preparationId);
 assert(request.family==='paired'&&request.phase==='funding'&&request.intentId===intentHash&&request.intentHash===intentHash
  &&request.adapter.kind==='paired-phase-v1'&&same(request.adapter.input,{intent,phase:'funding',before:funding.before})
  &&same(request.receivingWallets,[intent.wallet])&&same(row.walletSigners,[intent.wallet]));
 const costQuote=requirePairedFundingTerms(request.adapter.input);
 assert(partials.length===1&&partials[0].preparationId===preparationId&&partials[0].publicKey===intent.wallet);
 const transactionBase64=partials[0].walletTransactionBase64;
 const checked=requirePairedClaimOriginal({...request.adapter.input,original:{transactionBase64}});
 assert(same(checked.missingSigners,[intent.authority])&&checked.messageHash===row.messageHash
  &&checked.signature===partials[0].signature&&checked.wireHash===partials[0].wireHash);
 const walletApproval={transactionBase64,messageHash:checked.messageHash,signature:checked.signature,wireHash:checked.wireHash};
 return{request:{...request,transactionBase64},walletApproval,costQuote,custody:{preparationId,reservationId:pairedReservationScope(row).reservationId}};
}

export async function requirePairedFundingSource(context,row){
 const {store,env,connection}=context,r=row.request,{intent,before}=r.adapter.input;
 requirePairedFundingEnabled(env,intent.kind);
 const claim=await requireOwnedPairedClaimRepository(store).read({generationId:r.generationId,intentId:r.intentId});
 const funding=claim?.phases.funding;
 assert(funding?.custody&&!funding.signing&&!funding.original&&!funding.proof&&claim.status==='prepared','Actual open private paired funding required.');
 const saved=await readPairedFundingArchive(store,claim,funding.custody.preparationId);
 assert(same(saved.request,r)&&same(saved.custody,funding.custody)&&row.reservationId===saved.custody.reservationId
  &&same(saved.walletApproval,funding.walletApproval)&&same(saved.costQuote,funding.costQuote),'Paired wallet and custody originals differ.');
 const curve=await connection.getAccountInfoAndContext(bondingCurvePda(new PublicKey(intent.mint)),{commitment:'finalized',minContextSlot:before.slot});
 assert(Number.isSafeInteger(curve?.context?.slot)&&curve.context.slot>=before.slot);
 requirePairedClaimCurve(curve.value,intent);
 return saved.custody;
}

export function requirePairedFundingQuote(row,fresh){
 const r=row.request,{intent,before}=r.adapter.input,quote=requirePairedFundingTerms(r.adapter.input);
 assert(r.family==='paired'&&r.phase==='funding'&&r.adapter.kind==='paired-phase-v1'&&r.sources.length===1&&r.sources[0].kind==='protected-v3-launch'
  &&r.sources[0].mint===intent.mint&&same(r.receivingWallets,[intent.wallet]));
 assert(same(row.requiredSigners,[intent.wallet,intent.authority])&&row.walletContributions.length===1&&row.walletContributions[0].publicKey===intent.wallet);
 for(const value of [row.quote,fresh]){
  assert(value.activeGeneration&&same(value.quote,quote)&&same(value.walletContributions,row.walletContributions)
   &&same(value.requiredSigners,row.requiredSigners)&&value.maximumAuthorityDebitLamports===quote.maximumAuthorityDebitLamports
   &&value.maximumWalletDebitLamports===quote.maximumWalletDebitLamports&&value.nativeSource.intentHash===quote.intentHash
   &&value.nativeSource.sourceMembershipHash===hash(intent.sourceMembership)&&value.nativeSource.preparationSlot===before.slot
   &&value.policy.authorityFloorLamports==='3000000000'&&value.policy.authorityFloorComparison==='gte','Fixed paired monetary quote differs.');
 }
}

export function pairedUnsignedOnly(row){
 const funding=row?.phases?.funding;
 return row?.status==='prepared'&&Boolean(funding)&&Object.keys(row.phases).length===1
  &&same(Object.keys(funding).sort(),['before','beforeHash','messageHash']);
}
export function pairedExpiryObserved(before,height,valid){
 return Number.isSafeInteger(height)&&Number.isSafeInteger(before.lastValidBlockHeight)&&height>before.lastValidBlockHeight
  &&valid?.value===false&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=before.slot;
}
export function pairedFailureEvidence(terminal,expectedFee){
 const e=terminal.nativeEvidence;
 assert(terminal.outcome==='failed'&&e?.kind==='exact-finalized-failure-v1'&&e.error!=null&&e.feeLamports===expectedFee
  &&terminal.actualWalletDebitLamports===expectedFee&&terminal.actualAuthorityDebitLamports==='0','Exact failed paired payment and fee required.');
 return{signature:terminal.signature,wireHash:terminal.wireHash,proofHash:terminal.proofHash,transactionSlot:terminal.transactionSlot,
  feeLamports:e.feeLamports,error:structuredClone(e.error)};
}
