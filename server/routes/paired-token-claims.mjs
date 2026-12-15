import { Connection, PublicKey } from '@solana/web3.js';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { pairedClaimExecutionError } from '../paired-token-wallet-claims.mjs';
import { pairedClaimRows } from '../paired-token-claims.mjs';
import {requireOwnedPairedClaimService} from '../paired-claim-service.mjs';
import {readJsonBody} from '../request-body.mjs';
import {pairedReceiptRequest} from '../paired-claim-recovery.mjs';
import {requireOwnedPairedRecovery} from '../custody-resident-client.mjs';
import {requireOwnedPairedXClaimService} from '../paired-x-claim-service.mjs';

const ROUTE = /^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/paired-claim\/(creator|referral|x)$/;
const FLAGS = { creator:'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED', referral:'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED', x:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED' };

// A retained native receipt can be checked without admitting a fresh claim.
export function createPairedTokenClaimRoutes({ store, referralSession, xSession = async () => null, solanaCluster, solanaRpcUrl,
  respond, env = process.env, connectionFactory = (url, commitment) => new Connection(url, commitment),
  originAllowed = allowedAuthOrigin, listRows = pairedClaimRows,pairedClaimService=null,pairedXClaimService=null,pairedRecovery=null,body=req=>readJsonBody(req,{maxBytes:20000}) }) {
  const recovery=pairedRecovery?requireOwnedPairedRecovery(pairedRecovery,{store}):null;
  const service=pairedClaimService?requireOwnedPairedClaimService(pairedClaimService,{store}):null;
  const xService=pairedXClaimService?requireOwnedPairedXClaimService(pairedXClaimService,{store}):null;
  const json = (res, ...args) => { respond(res, ...args); return true; };
  const enabled = kind => solanaCluster === 'devnet' && env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED === 'true' && env[FLAGS[kind]] === 'true';
  const programId = () => String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
  const xUserOf = async req => { try { return String((await xSession(req))?.user?.id || '') || null; } catch { return null; } };

  async function unchanged(req,session,xUserId){
    const latest=await referralSession(req);
    return latest?.wallet===session.wallet&&Number.isFinite(latest.expiresAt)&&latest.expiresAt>Date.now()
      &&session.expiresAt>Date.now()&&(!xUserId||await xUserOf(req)===xUserId);
  }
  async function discover(req,session,xUserId,claims){
    if(!recovery||!Number.isFinite(session.expiresAt)||session.expiresAt<=Date.now()||!claims.some(row=>enabled(row.kind)))return claims;
    const saved=[];let cursor=null;
    // Follow the private cursor only. Bound the same way as the browser claim loop.
    for(let page=0;page<6;page++){
      const reply=await recovery.listPairedReceipts({wallet:session.wallet,expiresAt:session.expiresAt,xUserId,cursor});
      for(const receipt of reply.receipts)saved.push({...receipt,generationId:reply.generationId});
      cursor=reply.nextCursor;if(!cursor)break;
    }
    if(!await unchanged(req,session,xUserId))return claims;
    return claims.map(row=>{
      if(!enabled(row.kind))return row;
      const matches=saved.filter(r=>r.mint===row.mint&&r.kind===row.kind&&r.level===(row.level??null)
        &&r.quoteMint===row.quoteMint&&r.decimals===row.decimals);
      if(matches.length!==1)return row;
      const {generationId,intentId,quoteMint,decimals,intendedAmountUnits}=matches[0];
      return{...row,recovery:{generationId,intentId,quoteMint,decimals,amountUnits:intendedAmountUnits}};
    });
  }
  return async function handlePairedTokenClaims(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/paired-claims') {
      const session = await referralSession(req);
      if (!session?.wallet || session.wallet !== url.searchParams.get('wallet')) return json(res, 401, { error:'Sign in with this wallet to see pair-token rewards.' });
      if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !programId())
        return json(res, 200, { wallet:session.wallet, claims:[], enabled:false });
      const state = await store.read();
      const xUserId=await xUserOf(req);
      const rows = await listRows({ connection:connectionFactory(solanaRpcUrl, 'confirmed'), programId:programId(), state,
        wallet:session.wallet, xUserId, env });
      let claims=rows;
      try{claims=await discover(req,session,xUserId,rows);}catch{/* Keep balances visible without permitting a fresh action. */}
      const coins = Object.fromEntries(claims.map(row => [row.mint, { name:String(state.launches?.[row.mint]?.name || '').slice(0, 64),
        symbol:String(state.launches?.[row.mint]?.symbol || '').slice(0, 16) }]));
      return json(res, 200, { wallet:session.wallet, claims, coins, enabled:true,
        kinds:service?service.executionCapabilities():Object.fromEntries(Object.keys(FLAGS).map(kind => [kind, false])),
        executionUnavailable:{code:'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE',error:pairedClaimExecutionError().message} });
    }
    const match = req.method === 'POST' ? url.pathname.match(ROUTE) : null;
    if (!match) return false;
    const [, mint, kind] = match;
    if (!originAllowed(req, env.CORS_ORIGIN)) return json(res, 403, { error:'Claims require the app origin.' });
    if (!enabled(kind) || !programId()) return json(res, 503, { error:'Pair-token claims are not activated.' });
    const session = await referralSession(req);
    if (!session?.wallet || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your wallet to claim.' });
    const wallet = session.wallet, xUserId = kind === 'x' ? await xUserOf(req) : null;
    if (kind === 'x' && !xUserId) return json(res, 401, { error:'Sign in with X to claim this X reward.' });
    if(recovery){
      let request;
      try{request=pairedReceiptRequest(await body(req));}
      catch{return json(res,400,{error:'An exact saved pair-token receipt is required.',financialAdmission:false});}
      try{
        const result=await recovery.recoverPairedReceipt({generationId:request.generationId,intentId:request.intentId,
          wallet,expiresAt:session.expiresAt,xUserId,mint,kind});
        if(!await unchanged(req,session,xUserId))return json(res,401,{error:'The claiming account changed.',financialAdmission:false});
        return json(res,200,{mint,kind,wallet,generationId:result.generationId,intentId:result.intentId,
          quoteMint:result.quoteMint,decimals:result.decimals,status:result.status,
          ...(result.status==='paid'?{amountUnits:result.amountUnits}:{}),originalOnly:true,financialAdmission:false});
      }catch{return json(res,503,{error:'The saved pair-token receipt could not be verified.',originalOnly:true,financialAdmission:false});}
    }
    if(xService&&kind==='x'){
      requireOwnedPairedXClaimService(xService,{store});const input=await body(req);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['generationId','intentId','pairedClaimIntentIds','approvedTransactions'].includes(key))||typeof input.intentId!=='string')return json(res,503,{code:'PAIRED_X_NATIVE_PREPARATION_UNAVAILABLE',error:'The saved X claim is unavailable.',financialAdmission:false});
      const request={...input,session:{...session,xUserId},mint};let descriptor;
      try{descriptor=await xService.describe(request);}catch{return json(res,409,{code:'PAIRED_X_SCOPE_CHANGED',error:'This saved X claim belongs to another account or coin.',financialAdmission:false});}
      if(input.pairedClaimIntentIds!==undefined&&(!Array.isArray(input.pairedClaimIntentIds)||input.pairedClaimIntentIds.length!==1||input.pairedClaimIntentIds[0]!==descriptor.intentId))return json(res,400,{error:'The saved X claim changed.'});
      if(input.approvedTransactions!==undefined&&(!Array.isArray(input.approvedTransactions)||input.approvedTransactions.length!==1||input.approvedTransactions[0]?.intentId!==descriptor.intentId||input.approvedTransactions[0]?.phase!=='funding'))return json(res,400,{error:'The saved X approval changed.'});
      let result;try{result=input.approvedTransactions===undefined?await xService.prepare(request):await xService.submit({...request,transactionBase64:input.approvedTransactions[0].transactionBase64});}
      catch(error){if(error.status===503||error.code==='ERR_ASSERTION')return json(res,503,{...descriptor,status:'execution-unavailable',code:'PAIRED_SOURCE_ADMISSION_UNAVAILABLE',error:'Pair-token claims are unavailable right now.'});throw error;}
      if(Object.entries(descriptor).some(([key,value])=>result[key]!==undefined&&result[key]!==value))return json(res,409,{error:'The saved X claim details changed.',financialAdmission:false});
      return json(res,result.status==='execution-unavailable'?503:200,{...descriptor,...result,...(['funded','verified'].includes(result.status)?{status:'verification-pending'}:{}),financialAdmission:false});
    }
    if(service&&kind!=='x'){
      requireOwnedPairedClaimService(service,{store});const input=await body(req);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['generationId','intentId','pairedClaimIntentIds','approvedTransactions'].includes(key)))return json(res,400,{error:'The pair-token approval request changed.'});
      const request={...input,session,mint,kind};
      const result=input.approvedTransactions===undefined?await service.prepare(request):await service.submit(request);
      return json(res,result.status==='execution-unavailable'?503:200,{...result,mint,kind,wallet,financialAdmission:false});
    }
    const unavailable=pairedClaimExecutionError();
    return json(res,unavailable.status,{code:unavailable.code,error:unavailable.message,retryable:false});
  };
}

export const pairedClaimPath = path => ROUTE.test(path);
