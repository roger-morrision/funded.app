import { Connection, PublicKey } from '@solana/web3.js';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { pairedClaimExecutionError } from '../paired-token-wallet-claims.mjs';
import { pairedClaimRows } from '../paired-token-claims.mjs';
import {requireOwnedPairedClaimService} from '../paired-claim-service.mjs';
import {readJsonBody} from '../request-body.mjs';
import {requireOwnedPairedXClaimService} from '../paired-x-claim-service.mjs';

const ROUTE = /^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/paired-claim\/(creator|referral|x)$/;
const FLAGS = { creator:'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED', referral:'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED', x:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED' };

// Read-only pair-token balances remain available. Execution stays unavailable
// until an owned original journal and exact native receipt recovery are reviewed.
export function createPairedTokenClaimRoutes({ store, referralSession, xSession = async () => null, solanaCluster, solanaRpcUrl,
  respond, env = process.env, connectionFactory = (url, commitment) => new Connection(url, commitment),
  originAllowed = allowedAuthOrigin, listRows = pairedClaimRows,pairedClaimService=null,pairedXClaimService=null,body=req=>readJsonBody(req,{maxBytes:20000}) }) {
  const service=pairedClaimService?requireOwnedPairedClaimService(pairedClaimService,{store}):null;
  const xService=pairedXClaimService?requireOwnedPairedXClaimService(pairedXClaimService,{store}):null;
  const json = (res, ...args) => { respond(res, ...args); return true; };
  const enabled = kind => solanaCluster === 'devnet' && env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED === 'true' && env[FLAGS[kind]] === 'true';
  const programId = () => String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
  const xUserOf = async req => { try { return String((await xSession(req))?.user?.id || '') || null; } catch { return null; } };

  return async function handlePairedTokenClaims(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/paired-claims') {
      const session = await referralSession(req);
      if (!session?.wallet || session.wallet !== url.searchParams.get('wallet')) return json(res, 401, { error:'Sign in with this wallet to see pair-token rewards.' });
      if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !programId())
        return json(res, 200, { wallet:session.wallet, claims:[], enabled:false });
      const state = await store.read();
      const claims = await listRows({ connection:connectionFactory(solanaRpcUrl, 'confirmed'), programId:programId(), state,
        wallet:session.wallet, xUserId:await xUserOf(req), env });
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
