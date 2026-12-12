import assert from 'node:assert/strict';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';
import {assertXPrefundingContext,requireXPrefundingOriginal,X_PREFUND_PHASES} from './x-wallet-prefund-proof.mjs';
import {hasXWalletPrefundingMarker} from './v3-reward-funding-records.mjs';
const pick=(value,names)=>Object.fromEntries(names.map(name=>[name,value?.[name]]));

export function allowsXFundingPayer(row, {wallet, authority, proof}) {
  if (hasXWalletPrefundingMarker(row)) return Boolean(row.xWalletPreFunding);
  // Older receipts may omit the payer. A known third-party payer requires native evidence.
  return [row?.feePayer, proof?.feePayer].every(payer => payer == null || payer === wallet || payer === authority);
}

function assertRetainedNativeProof(attempt, {context, phase, signature}) {
  const proof = attempt.proof;
  assert(proof?.version === 1 && proof.schema === 'x-unfunded-wallet-fee-proof-v1'
    && attempt.proofHash === expiryObjectHash(proof) && proof.contextHash === context.hash
    && attempt.phase === phase && proof.phase === phase && proof.signature === signature && proof.finalized === true
    && Number.isSafeInteger(proof.transactionSlot) && proof.transactionSlot > 0
    && Number.isSafeInteger(proof.programDataContextSlot) && proof.programDataContextSlot >= proof.transactionSlot
    && (proof.failed || Number.isSafeInteger(proof.accountContextSlot) && proof.accountContextSlot >= proof.programDataContextSlot)
    && proof.balanceDeltaVerified === true && typeof proof.failed === 'boolean'
    && proof.originalOnly === true && proof.fundingVerified === (!proof.failed && phase === 'funding')
    && (proof.failed ? proof.error != null : proof.error === null)
    && proof.authorityAccountRentLamports === (proof.failed ? '0' : String(attempt.rentLamports))
    && proof.feePayer === context.wallet && proof.feeLamports === attempt.feeLamports,
  'The retained outer X native fee proof differs.');
}

function assertFinalizedForeignFunding(state, envelope, userId) {
  const {context, attempts} = envelope;
  const {intent} = context;
  const launch = state.launches[intent.mint];
  assert(intent.creator === launch.creatorWallet && intent.initialAuthority === launch.pumpFeeRoute.initialAuthority
    && allocationAuditHash(intent.split) === allocationAuditHash(launch.pumpFeeRoute.protocolSplit || {}),
  'The foreign X funding launch context differs.');

  assert(envelope.version === 1 && attempts?.funding
    && Object.keys(attempts).every(phase => X_PREFUND_PHASES.includes(phase)),
  'The foreign X funding must have a retained funding original.');
  const fees = X_PREFUND_PHASES.filter(phase => Object.hasOwn(attempts, phase)).map(phase => {
    const attempt = attempts[phase];
    assert(attempt?.state === 'verified' && attempt.transactionBase64 && attempt.proof,
      'The foreign X funding originals must be successfully finalized.');
    const {signature} = requireXPrefundingOriginal(attempt, {context});
    assertRetainedNativeProof(attempt, {context, phase, signature});
    const {proof} = attempt;
    assert(attempt.signature === signature && attempt.messageHash && proof.failed === false,
    'The foreign X funding originals must be successfully finalized.');
    return {phase, signature, feePayer: proof.feePayer, feeLamports: String(proof.feeLamports),
      authorityAccountRentLamports: proof.authorityAccountRentLamports};
  });

  const funding = attempts.funding;
  const funded = funding.proof.funded;
  const fundingFields = ['signature', 'mint', 'programId', 'cluster', 'genesisHash', 'recipient',
    'category', 'withdrawal', 'balanceDeltaVerified', 'feePayer', 'feeLamports'];
  assert.deepEqual(pick(funded, [...fundingFields, 'amount']), {
    signature: funding.signature, mint: intent.mint, programId: context.programId, cluster: context.cluster,
    genesisHash: context.genesisHash, recipient: intent.recipient, category: 0, withdrawal: intent.withdrawal,
    balanceDeltaVerified: true, feePayer: context.wallet, feeLamports: funding.feeLamports,
    amount: intent.amountLamports,
  }, 'The foreign X funding native proof differs from its original.');

  const envelopeHash = allocationAuditHash(envelope);
  const feeHash = allocationAuditHash(fees);
  const batch = intent.sources.length > 1 ? {
    withdrawalId: intent.fundingId, totalAmount: intent.amountLamports,
    sources: intent.sources.map(({source, amount}) => ({source, amount})),
  } : undefined;
  // The transfer funded every original member, even when only a subset is being claimed.
  for (const member of intent.sources) {
    const {source} = member;
    const collection = state.collections?.[source];
    const settlement = state.v3Settlements?.[source];
    const allocation = settlement?.allocationPlan;
    const row = state.v3CreatorRewardFunding?.[source];
    assert(collection?.mint === intent.mint && collection.signature === source && collection.status === 'collected'
      && collection.onchainVerified === true && collection.cluster === context.cluster
      && collection.scope === 'per-mint-v3' && collection.attribution === 'mint-verified'
      && collection.programId === context.programId
      && settlement?.mint === intent.mint && settlement.status === 'finalized'
      && settlement.collectionSignature === source && settlement.settlementSignature === member.settlementSignature
      && allocationAuditHash(allocation) === member.allocationHash
      && String(allocation?.creatorDirected?.xUserId) === String(userId)
      && String(allocation?.creatorDirected?.xLamports) === member.amount,
    'The foreign X funding source original changed.');
    assert(row?.status === 'finalized' && row.collectionSignature === source && row.amount === member.amount
      && row.signedTransaction === funding.transactionBase64 && row.receiptAddress === intent.withdrawal
      && allocationAuditHash(row.xWalletPreFunding) === envelopeHash
      && row.xWalletFeeProofsHash === feeHash && allocationAuditHash(row.xWalletFeeProofs) === feeHash,
    'The foreign X funding member or retained fees differ.');
    assert.deepEqual(row.batch, batch, 'The foreign X funding batch differs.');
    assert.equal(row.batchTotalAmount, batch?.totalAmount, 'The foreign X funding batch amount differs.');
    assert.deepEqual(pick(row, fundingFields), pick(funded, fundingFields),
      'The foreign X funding member differs from its native proof.');
  }
}

// Internal read-only closure. Neither HTTP JSON nor an environment flag can
// replace the captured outer claim, or turn unverified history into spent fees.
export async function createXClaimOuterFeeReader({store,mint,userId,wallet,sources,programId,authority,approvedHash,sessionsCurrent,getConnection}){
 assert(Array.isArray(sources)&&sources.length>0&&new Set(sources).size===sources.length);
 const selected=[...sources].sort(),set=new Set(selected),identity=state=>{
  const launch=state.launches?.[mint];assert(launch?.mint===mint&&launch.cluster==='devnet'&&launch.onchainVerified===true&&String(launch.xUserId)===String(userId)
   &&launch.pumpFeeRoute?.programId===programId&&launch.pumpFeeRoute.initialAuthority===authority);
  return allocationAuditHash({mint,userId:String(userId),wallet,sources:selected,launch:pick(launch,['mint','cluster','genesisHash','onchainVerified','xUserId','creatorWallet','pumpFeeRoute','feeDistribution']),
   records:selected.map(source=>{const c=state.collections?.[source],s=state.v3Settlements?.[source];assert(c?.mint===mint&&c.signature===source&&c.cluster==='devnet'&&c.onchainVerified&&s?.mint===mint&&s.status==='finalized'&&String(s.allocationPlan?.creatorDirected?.xUserId)===String(userId));
    return{source,collection:pick(c,['signature','mint','cluster','genesisHash','scope','status','onchainVerified','attribution','programId','claimId','collectedLamports','router']),settlement:pick(s,['mint','cluster','genesisHash','status','collectionSignature','settlementSignature','allocationPlan'])};})});
 },captured=identity(await store.read());
 const feesFromState=state=>{
  assert(identity(state)===captured,'The captured outer X claim source set changed.');
  const fees=new Map(),contexts=new Set(),pending=new Map(),failedOriginals=[];let complete=true;
  const add=p=>{assert(p.feePayer===wallet&&typeof p.signature==='string'&&/^(0|[1-9]\d*)$/.test(String(p.feeLamports)));const tuple={signature:p.signature,feePayer:wallet,feeLamports:String(p.feeLamports)},prior=fees.get(tuple.signature);assert(!prior||allocationAuditHash(prior)===allocationAuditHash(tuple),'Conflicting outer X fee original.');fees.set(tuple.signature,tuple);};
  for(const source of selected){const row=state.v3CreatorRewardFunding?.[source];if(!row)continue;
   assert(allowsXFundingPayer(row,{wallet,authority}),'The retained X funding original is unavailable.');
   const envelope=row.xWalletPreFunding;
   if(!envelope){complete=false;continue;} // Legacy/unknown fee assertions are not native-original evidence.
   const context=assertXPrefundingContext(envelope.context),i=context.intent;
   assert(context.authority===authority&&context.programId===programId&&context.programDataSha256===approvedHash&&i.mint===mint,'The outer X fee original belongs to another identity.');
   assert(i.sources.some(s=>s.source===source),'The X fee original does not contain its selected source.');
   if (context.wallet !== wallet) {
    if (!contexts.has(context.hash)) {
     assertFinalizedForeignFunding(state, envelope, userId);
     contexts.add(context.hash);
    }
    continue;
   }
   const contained=i.sources.every(s=>set.has(s.source));if(!contained)complete=false;
   for(const member of i.sources){if(!set.has(member.source))continue;const s=state.v3Settlements?.[member.source];assert(s?.settlementSignature===member.settlementSignature&&allocationAuditHash(s.allocationPlan)===member.allocationHash&&String(s.allocationPlan.creatorDirected.xLamports)===member.amount,'The outer X fee source original changed.');
    const sibling=state.v3CreatorRewardFunding?.[member.source]?.xWalletPreFunding;assert(sibling&&allocationAuditHash(sibling)===allocationAuditHash(envelope),'A shared X fee original has inconsistent member records.');}
   if(row.xWalletFeeProofs!==undefined){assert(allocationAuditHash(row.xWalletFeeProofs)===row.xWalletFeeProofsHash,'The stored X fee tuple hash changed.');
    for(const tuple of row.xWalletFeeProofs){const a=envelope.attempts?.[tuple.phase];assert(a?.proof&&a.proof.signature===tuple.signature&&a.proof.feePayer===tuple.feePayer&&String(a.proof.feeLamports)===String(tuple.feeLamports),'The stored X fee tuple differs from its native original.');}}
   if(contexts.has(context.hash))continue;contexts.add(context.hash);
   for(const [phase,a]of Object.entries(envelope.attempts||{})){
    if(!a.transactionBase64){if(a.signingToken){complete=false;pending.set(a.signature||'context:'+context.hash,context.hash);}continue;}
    const original=requireXPrefundingOriginal(a,{context}),p=a.proof;
    if(!p||!['verified','finalized-failed'].includes(a.state)){complete=false;pending.set(original.signature,context.hash);continue;}
    assertRetainedNativeProof(a,{context,phase,signature:original.signature});if(contained)add(p);if(p.failed)failedOriginals.push({signature:p.signature,contextHash:context.hash,status:'finalized-failed'});
   }
  }
  const proofs=[...fees.values()].sort((a,b)=>a.signature.localeCompare(b.signature));
  const pendingOriginals=[...pending].map(([key,contextHash])=>({signature:key.startsWith('context:')?null:key,contextHash,status:'unknown'}));
  return{scopeHash:captured,proofs,grossRewardLamports:String(selected.reduce((n,key)=>n+BigInt(state.v3Settlements[key].allocationPlan.creatorDirected.xLamports),0n)),knownUserNetworkFeesLamports:String(proofs.reduce((n,p)=>n+BigInt(p.feeLamports),0n)),complete,unresolvedOriginal:pending.size>0,pendingSignatures:[...pending.keys()].filter(s=>!s.startsWith('context:')).sort(),pendingOriginals,blockingOriginals:[...pendingOriginals,...failedOriginals]};
 };
 const read=async()=>feesFromState(await store.read());
 if(typeof getConnection==='function')read.getConnection=getConnection;
 read.assertState=state=>assert(identity(state)===captured,'The captured outer X claim changed before its durable signing reservation.');
 read.assertFreshEligibility=state=>{
  read.assertState(state);
  for(const source of selected){
   const claim=state.v3XClaims?.[source];
   assert(claim?.status!=='paid'&&(!claim?.wallet||claim.wallet===wallet),'A selected X claim is unavailable to this receiving wallet.');
  }
 };
 read.assertFreshAuthorization=async()=>{
  read.assertFreshEligibility(await store.read());
  if(sessionsCurrent)assert(await sessionsCurrent(),'The originating X or receiving-wallet session changed.');
 };
 read.captureRenewalGuard=async()=>{
  const state=await store.read(),outer=feesFromState(state);
  assert(outer.unresolvedOriginal===false&&outer.blockingOriginals.length===0,'An outer X original blocks renewal.');
  const originals=state=>allocationAuditHash(selected.map(source=>({source,funding:state.v3CreatorRewardFunding?.[source],claim:state.v3XClaims?.[source]})));
  const expected=originals(state);
  return current=>{read.assertFreshEligibility(current);assert(originals(current)===expected,'The outer X originals changed during renewal.');};
 };
 return Object.freeze(read);
}
export function xClaimSourceHash(state,{mint,userId,wallet,sources}){
 assert(Array.isArray(sources)&&sources.length>0&&new Set(sources).size===sources.length);
 const launch=state.launches?.[mint];assert(launch?.mint===mint&&String(launch.xUserId)===String(userId));
 const rows=sources.map(source=>{
  const c=state.collections?.[source],s=state.v3Settlements?.[source],f=state.v3CreatorRewardFunding?.[source],x=state.v3XClaims?.[source];
  assert(c&&s&&f&&x,'Complete X source bindings are required.');
  return{source,
   collection:pick(c,['signature','mint','cluster','genesisHash','scope','status','onchainVerified','attribution','programId','claimId','collectedLamports','router']),
   settlement:pick(s,['mint','cluster','genesisHash','status','collectionSignature','settlementSignature','allocationPlan']),
   funding:pick(f,['mint','cluster','genesisHash','status','programId','signature','recipient','amount','balanceDeltaVerified','batch','residualPlanHash','holderAmount','feePayer','feeLamports','xWalletFeeProofs','xWalletFeeProofsHash']),
   claim:pick(x,['collectionSignature','sourceCollectionSignature','residualPlanHash','mint','xUserId','wallet','amountLamports','fundingSignature','batchId'])};
 });
 return allocationAuditHash({version:1,mint,userId:String(userId),wallet,sources,launch:pick(launch,['mint','cluster','genesisHash','onchainVerified','xUserId','creatorWallet','pumpFeeRoute','feeDistribution']),rows});
}
export function xClaimFundingFees(state,{sources,wallet}){
 const known=new Map(),historicalOther=new Map();let complete=true;
 const add=proof=>{
  assert(typeof proof?.signature==='string'&&proof.signature.length>0&&typeof proof.feePayer==='string'&&/^[0-9]+$/.test(String(proof.feeLamports)));
  const value={phase:proof.phase||'funding',signature:proof.signature,feePayer:proof.feePayer,feeLamports:String(proof.feeLamports),...(proof.authorityAccountRentLamports!==undefined?{authorityAccountRentLamports:String(proof.authorityAccountRentLamports)}:{})};
  const map=value.feePayer===wallet?known:historicalOther,prior=map.get(value.signature);
  if(prior)assert(allocationAuditHash(prior)===allocationAuditHash(value),'Conflicting original X fee proof.');map.set(value.signature,value);
 };
 for(const source of sources){
  const funding=state.v3CreatorRewardFunding?.[source];assert(funding?.status==='finalized');
  if(funding.xWalletFeeProofs!==undefined){
   const proofs=funding.xWalletFeeProofs;assert(Array.isArray(proofs)&&allocationAuditHash(proofs)===funding.xWalletFeeProofsHash,'Immutable X funding fee proof hash differs.');
   assert(proofs.some(p=>p.signature===funding.signature),'Original funding fee is missing.');proofs.forEach(add);
  }else if(typeof funding.feePayer==='string'&&/^[0-9]+$/.test(String(funding.feeLamports))){add({phase:'funding',signature:funding.signature,feePayer:funding.feePayer,feeLamports:funding.feeLamports});complete=false;}
  else complete=false;
 }
 const sorted=map=>[...map.values()].sort((a,b)=>a.signature<b.signature?-1:a.signature>b.signature?1:0);
 return{fundingFeeProofs:complete?sorted(known):undefined,knownFundingFeeProofs:sorted(known),historicalOtherFeeProofs:sorted(historicalOther),
  fundingFeeCoverage:complete?'complete-retained-originals':'incomplete-historical-funding'};
}
