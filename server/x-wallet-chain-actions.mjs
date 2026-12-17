import {createXWalletRewardTransport} from './x-wallet-reward-transport.mjs';
import {xWalletContext} from './x-wallet-reward-proof.mjs';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';
import {createGenerationRewardBoundary,guardedGenerationRewardSend} from './devnet-generation-reward-boundary.mjs';

// Internal action boundary. Dependencies are the original chain callbacks;
// mutable source/store observations stay inside the moved call-time bodies.
export function createXWalletChainActions({xWalletClaim,program,authority,expectedProgramDataSha256,cluster,connection,requireReady,ensureCycle,prepareLeaf,finalizedSend,executeRewardExpiry,generation,applicationStore,rewardStore}) {
  const generationBoundary=createGenerationRewardBoundary({generation,applicationStore,rewardStore});
  const xContext=xWalletClaim?xWalletContext(xWalletClaim.plan,{programId:String(program),authority:String(authority.publicKey),programDataSha256:expectedProgramDataSha256}):null;
  if(xWalletClaim&&cluster!=='devnet')throw Error('X wallet-fee transport is not admitted on this network.');
  const xTransport=xWalletClaim?createXWalletRewardTransport({...xWalletClaim,context:xContext,connection,authority,
    generation,applicationStore,generationRewardStore:rewardStore,assertCurrent:async()=>{await requireReady(xWalletClaim.plan);await xWalletClaim.assertCurrent();}}):null;

  async function send(transaction,options={}) {
    generationBoundary.begin();
    if(generationBoundary.selected())return guardedGenerationRewardSend({boundary:generationBoundary,scope:options.generationPermit,original:options.generationOriginal});
    await requireReady();
    // X claims: the app signs and pays setup (vault, reserve, cycle); the receiving wallet
    // approves only the payout, which executeWalletX sends through xTransport.
    return finalizedSend(connection,transaction,[authority],{cluster,programId:program.toBase58(),expectedProgramDataSha256,...options});
  }

  // Only the wallet-requested X route uses this path. The generic scheduler
  // retains old original recovery and cannot initiate these signatures.
  async function executeWalletX(plan,{recoveryOnly=false,generationPermit}={}){
    const sourceScope=await generationBoundary.acquire(plan,'payout',{generationPermit});
    if(!xTransport||xWalletContext(plan,xContext).hash!==xContext.hash)throw Error('Exact X wallet-fee claim context is required.');
    const store=xWalletClaim.store,leaf=plan.manifest.leaves[0];
    // An approved co-signed payout is sent before the cycle and payout are rebuilt below.
    if(!recoveryOnly)await xTransport.sendApprovedPresigned(xWalletClaim?.walletApprovalId);
    let proofs=await xTransport.reconcileAll(),payout=proofs.find(p=>p.phase==='payout');
    if(!payout&&!recoveryOnly){
      const cycleScope=await generationBoundary.acquire(plan,'reward-cycle');
      const cycle=await ensureCycle(plan,{generationPermit:cycleScope});
      await xTransport.commitVerifiedPhaseMetadata('cycle',state=>{const row=state.schedules?.[plan.id];if(!row||xWalletContext(row,xContext).hash!==xContext.hash)throw Error('X source changed before cycle publication.');row.cycle=cycle.address;row.receiptMode='legacy';row.cycleSignature||=cycle.signature||null;row.status='distributing';});
      const prepared=await prepareLeaf(plan,leaf);
      if(prepared.paid)throw Error('An existing X payment needs its own exact durable original; no historical substitution is allowed.');
      await xTransport.send(prepared.transaction);proofs=await xTransport.reconcileAll();payout=proofs.find(p=>p.phase==='payout');
    }
    if(!payout)return{status:'verification-pending',originalOnly:true};
    const fees=new Map(proofs.map(p=>[p.signature,p]));
    const funding=plan.xClaim.fundingFeeProofs;
    if(funding!==undefined){if(!Array.isArray(funding))throw Error('X funding fee proof list differs.');for(const p of funding){
      if(typeof p.signature!=='string'||p.feePayer!==xContext.wallet||!/^[0-9]+$/.test(String(p.feeLamports)))throw Error('X funding fee proof differs.');
      const prior=fees.get(p.signature);if(prior&&String(prior.feeLamports)!==String(p.feeLamports))throw Error('X fee original conflicts.');fees.set(p.signature,p);
    }}
    const total=[...fees.values()].reduce((n,p)=>n+BigInt(p.feeLamports),0n),post=proofs.reduce((n,p)=>n+BigInt(p.feeLamports),0n);
    const result={...payout,walletNetworkFeesLamports:String(total),postFundingWalletNetworkFeesLamports:String(post),
      feeCoverage:funding===undefined?'post-funded-stages-only':'complete-retained-originals',netClaimLamports:funding===undefined?null:String(BigInt(leaf.amount)-total)};
    return xTransport.commitVerifiedPhaseMetadata('payout',state=>{const row=state.schedules?.[plan.id],attempt=row?.xWalletAttempts?.payout;
      if(!row||xWalletContext(row,xContext).hash!==xContext.hash||attempt?.state!=='verified'||attempt.signature!==result.signature
        ||attempt.proofHash!==expiryObjectHash(payout))throw Error('X payment lacks its durable exact original proof.');
      const previous=row.payments?.[leaf.recipient];if(previous?.status==='paid'&&previous.signature!==result.signature)throw Error('An X reward already has another original payment.');
      const payment={...result,status:'paid',index:leaf.index,amount:leaf.amount,amountReceived:leaf.amount,paidAt:previous?.paidAt||new Date().toISOString()};
      row.payments||={};row.payments[leaf.recipient]=payment;row.status='paid';row.paidAt||=payment.paidAt;
      return{...payment,alreadyPaid:previous?.status==='paid'};
    });
  }

  // Release the unpaid part of a reserved cycle that can never be fully paid.
  // Tokens stay in the vault; the program rejects every later payout of the cycle.
  async function expireCycle(plan,{store,recoveryOnly=false,generationPermit}={}) {
    const sourceScope=await generationBoundary.acquire(plan,'reward-expiry',{generationPermit});
    if(plan.kind==='x')recoveryOnly=true;
    return executeRewardExpiry({store,plan,connection,programId:program,currentAuthority:authority.publicKey,
      cluster,expectedProgramDataSha256,send,requireReady,recoveryOnly,generation,applicationStore,generationRewardStore:rewardStore,generationPermit:sourceScope});
  }

  return {xContext,xTransport,send,executeWalletX,expireCycle};
}

// Preserve the already constructed cleanup callback, without rebinding or
// replacing its store, verifier or transport dependencies.
export function createXWalletCleanupGuard(rawCleanupReceipts,{generation,applicationStore,rewardStore}={}) {
  const boundary=createGenerationRewardBoundary({generation,applicationStore,rewardStore});
  const cleanupReceipts=async(plan,{generationPermit}={})=>{
    await boundary.acquire(plan,'reward-cleanup',{generationPermit});
    if(plan.kind==='x')throw Object.assign(Error('X receipt cleanup is optional; no fresh app-paid cleanup is authorized. Retain any original cleanup receipt for reconciliation.'),{code:'X_WALLET_ORIGINAL_PENDING'});
    return rawCleanupReceipts(plan);
  };

  return cleanupReceipts;
}
