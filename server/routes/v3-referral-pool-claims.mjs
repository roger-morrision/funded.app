import {randomUUID} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {SharedRpcConnection as Connection} from '../rpc-connection.mjs';
import {allowedAuthOrigin} from '../x-auth.mjs';
import {sendFinalizedSolPayout,reconcileFinalizedSolPayout} from '../referral-sol-transfer.mjs';
import {REFERRAL_POOL_CLAIMS,referralPoolBalance,referralPoolClaimFor,referralPoolWallet,
  selectReferralPoolClaim} from '../v3-referral-pool.mjs';

// One click pays a referrer's whole unclaimed pooled balance (up to the per-claim limit)
// from the referral pool wallet. The claim row locks its ledger entries before signing,
// the signature is journaled before broadcast, and an unproven transfer is only ever
// reconciled, never replaced.
const DEFAULT_MAX_CLAIM_LAMPORTS=5_000_000_000n;
const STALE_UNSIGNED_MS=120_000;
const FEE_MARGIN_LAMPORTS=10_000n;

export function createV3ReferralPoolClaimRoutes({store,referralSession,referralPayoutKeypair=()=>null,solanaCluster,
  solanaRpcUrl,respond,env=process.env,connectionFactory=url=>new Connection(url,'confirmed'),
  sendPayout=sendFinalizedSolPayout,reconcilePayout=reconcileFinalizedSolPayout,now=()=>Date.now()}){
  const json=(res,...args)=>{respond(res,...args);return true;};
  const maxLamports=()=>{try{const value=BigInt(env.FUNDED_V3_REFERRAL_POOL_MAX_CLAIM_LAMPORTS||DEFAULT_MAX_CLAIM_LAMPORTS);
    return value>0n?value:DEFAULT_MAX_CLAIM_LAMPORTS;}catch{return DEFAULT_MAX_CLAIM_LAMPORTS;}};
  const setClaim=(id,change)=>store.update(state=>{
    const claim=state[REFERRAL_POOL_CLAIMS]?.[id];
    if(!claim)throw new Error('Referral pool claim is missing.');
    return state[REFERRAL_POOL_CLAIMS][id]={...claim,...change(claim)};
  });
  const exactProof=(transfer,claim)=>transfer?.finalized===true&&transfer.to===claim.wallet
    &&String(transfer.amountLamports)===claim.amountLamports&&transfer.recipientDeltaLamports===transfer.amountLamports;
  const paid=(claim,transfer)=>setClaim(claim.id,current=>{
    if(!['executing','verification-pending'].includes(current.status)||current.pendingSignature!==transfer.signature)
      throw new Error('Referral pool claim changed during reconciliation.');
    return{status:'paid',payoutSignature:transfer.signature,paidAt:new Date(now()).toISOString()};
  });
  const result=(claim,state)=>({claim,balance:referralPoolBalance(state,claim.wallet,{env,now:now()})});

  return async function handleV3ReferralPoolClaims(req,res,url){
    if(req.method!=='POST'||url.pathname!=='/api/referral-pool/claim')return false;
    if(solanaCluster!=='devnet')return json(res,403,{error:'Pooled referral claims run on the Devnet app only.'});
    const pool=referralPoolWallet(env,solanaCluster);
    if(!pool)return json(res,503,{error:'Pooled referral claims are not enabled.'});
    const session=await referralSession(req);
    if(!allowedAuthOrigin(req,env.CORS_ORIGIN)||!session?.wallet)
      return json(res,403,{error:'Approve referral access with your wallet first.'});
    const wallet=session.wallet;
    let payer;try{payer=referralPayoutKeypair();}catch{}
    if(!payer?.publicKey||payer.publicKey.toBase58()!==pool)
      return json(res,503,{error:'The referral pool signer is not configured. Your balance is unchanged.'});
    const recipient=new PublicKey(wallet),connection=connectionFactory(solanaRpcUrl);
    let state=await store.read();
    const open=referralPoolClaimFor(state,wallet);
    if(open?.pendingSignature){
      try{
        const transfer=await reconcilePayout({connection,payer:new PublicKey(open.from||pool),recipient,
          lamports:Number(open.amountLamports),signature:open.pendingSignature});
        if(!exactProof(transfer,open))throw new Error('No exact finalized proof.');
        const claim=await paid(open,transfer);
        return json(res,200,{status:'paid',...result(claim,await store.read())});
      }catch{
        return json(res,202,{status:'verification-pending',signature:open.pendingSignature,amountLamports:open.amountLamports,retryable:true});
      }
    }
    if(open){
      // An unsigned lock never reached the network; release it once its request is surely gone.
      if(now()-Date.parse(open.startedAt||0)<STALE_UNSIGNED_MS)return json(res,409,{error:'A referral claim is already in progress.'});
      // (The signature is journaled before broadcast, so no signature means nothing was sent.)
      await setClaim(open.id,current=>['executing','verification-pending'].includes(current.status)&&!current.pendingSignature
        ?{status:'released',releasedAt:new Date(now()).toISOString(),reason:'stale-unsigned'}:{});
      state=await store.read();
    }
    const balance=referralPoolBalance(state,wallet,{env,now:now()});
    const pick=selectReferralPoolClaim(balance,maxLamports());
    if(pick.amountLamports<=0n)return json(res,409,{error:BigInt(balance.claimableLamports)>0n
      ?'A single referral reward exceeds the per-claim limit. Contact support.':'No unclaimed referral rewards.',balance});
    // Every signed but unproven claim still owes its amount; keep it covered before signing another.
    const owed=Object.values(state[REFERRAL_POOL_CLAIMS]||{}).filter(item=>['executing','verification-pending'].includes(item?.status))
      .reduce((sum,item)=>sum+BigInt(item.amountLamports||0),0n);
    const[poolBalance,rentMinimum]=await Promise.all([connection.getBalance(new PublicKey(pool),'finalized'),
      connection.getMinimumBalanceForRentExemption(0,'finalized')]);
    if(BigInt(poolBalance)<owed+pick.amountLamports+BigInt(rentMinimum)+FEE_MARGIN_LAMPORTS)
      return json(res,503,{error:'The referral pool is waiting for its next sweep. Your balance is unchanged; try again shortly.',retryable:true});
    const claim=await store.update(current=>{
      if(referralPoolClaimFor(current,wallet))return null;
      const fresh=referralPoolBalance(current,wallet,{env,now:now()});
      const claimable=new Set(fresh.rows.filter(row=>row.status==='claimable').map(row=>row.key));
      if(pick.entries.some(key=>!claimable.has(key)))return null;
      const created={id:`refpool_${randomUUID()}`,wallet,entries:pick.entries,amountLamports:String(pick.amountLamports),
        from:pool,status:'executing',startedAt:new Date(now()).toISOString()};
      (current[REFERRAL_POOL_CLAIMS]||={})[created.id]=created;
      return created;
    });
    if(!claim)return json(res,409,{error:'Your referral balance changed. Refresh and try again.'});
    try{
      const transfer=await sendPayout({connection,payer,recipient,lamports:Number(pick.amountLamports),
        onSigned:async({signature,from})=>{await setClaim(claim.id,current=>{
          if(current.status!=='executing'||current.pendingSignature)throw new Error('Referral pool signature journal is unavailable.');
          return{pendingSignature:signature,from,signedAt:new Date(now()).toISOString()};
        });}});
      if(!exactProof(transfer,claim))throw Object.assign(new Error('Referral pool payout has no exact finalized proof.'),{pendingSignature:transfer?.signature});
      const done=await paid(claim,transfer);
      return json(res,200,{status:'paid',...result(done,await store.read())});
    }catch(error){
      const saved=await setClaim(claim.id,current=>error?.safeToRetry&&!current.pendingSignature
        ?{status:'released',releasedAt:new Date(now()).toISOString(),reason:String(error.message||error).slice(0,300)}
        :{status:'verification-pending',pendingSignature:current.pendingSignature||error?.pendingSignature||null,
          lastError:String(error?.message||error).slice(0,300)});
      if(saved.status==='released')return json(res,409,{error:String(error.message||error)});
      return json(res,202,{status:'verification-pending',signature:saved.pendingSignature,amountLamports:saved.amountLamports,retryable:true});
    }
  };
}
