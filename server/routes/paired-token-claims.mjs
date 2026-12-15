import { Connection, PublicKey } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { allowedAuthOrigin } from '../x-auth.mjs';
import { pairedClaimExecutionError } from '../paired-token-wallet-claims.mjs';
import {createHash} from 'node:crypto';
import { pairedClaimRows,projectPairedReceipts } from '../paired-token-claims.mjs';
import {requireOwnedPairedClaimService} from '../paired-claim-service.mjs';
import {readJsonBody} from '../request-body.mjs';
import {pairedReceiptRequest} from '../paired-claim-recovery.mjs';
import {requireOwnedPairedRecovery} from '../custody-resident-client.mjs';
import {requireCustodyPairedApp} from '../custody-paired-app.mjs';
import {requireOwnedPairedXClaimService} from '../paired-x-claim-service.mjs';

const ROUTE = /^\/api\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/paired-claim\/(creator|referral|x)$/;
const FLAGS = { creator:'FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED', referral:'FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED', x:'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED' };

export function pairedListingScope({pins,wallet,xUserId,programId,generationId,history}){
  const {pairedDeployment,generationIdentityDigest}=pins;
  assert.equal(pins.generationId,generationId);assert.equal(pairedDeployment.programId,programId);
  if(history){
    assert.equal(history.generationId,generationId);assert.equal(history.generationIdentityDigest,generationIdentityDigest);
  }
  return createHash('sha256').update(JSON.stringify([generationId,generationIdentityDigest,pairedDeployment,wallet,xUserId])).digest('hex');
}
export function pairedPublicEnvelope(data,{pins,wallet,xUserId,programId,generationId,before}){
  assert(data.schemaVersion===1&&data.mode==='paired-private-v1'&&data.financialAdmission===false
    &&data.wallet===wallet&&data.generationId===generationId);
  const receiptScope=pairedListingScope({pins,wallet,xUserId,programId,generationId});
  assert.equal(receiptScope,before);
  const result={...data,pairedDeployment:pins.pairedDeployment,receiptScope};
  assert(Buffer.byteLength(JSON.stringify(result))<=8192);
  return result;
}
export function pairedPageRequest(params){
  const keys=[...params.keys()];
  assert(keys.length<=2&&new Set(keys).size===keys.length&&params.has('wallet')
    &&keys.every(key=>['wallet','discoveryAfter','receiptAfter'].includes(key)));
  const cursor=params.get('receiptAfter')??params.get('discoveryAfter');
  assert(cursor===null||/^[a-f0-9]{64}$/.test(cursor));
  return{discovery:!params.has('receiptAfter'),receipts:!params.has('discoveryAfter'),cursor};
}
export async function discoverPairedReceipts({claims,enabled,cursor,read}){
  const page=await read(cursor);
  const receipts=page.receipts.map(r=>({...r,generationId:page.generationId}));
  return{claims:claims.map(row=>projectPairedReceipts(row,enabled(row.kind)?receipts:[])),
    nextReceiptCursor:page.nextCursor,receiptsIncomplete:Boolean(page.nextCursor),receiptGeneration:page.generationId};
}

// A retained native receipt can be checked without admitting a fresh claim.
export function createPairedTokenClaimRoutes({ store, referralSession, xSession = async () => null, solanaCluster, solanaRpcUrl,
  respond, env = process.env, connectionFactory = (url, commitment) => new Connection(url, commitment),
  originAllowed = allowedAuthOrigin, listRows = pairedClaimRows,pairedClaimService=null,pairedXClaimService=null,pairedRecovery=null,pairedApp=null,body=req=>readJsonBody(req,{maxBytes:20000}) }) {
  const recovery=pairedRecovery?requireOwnedPairedRecovery(pairedRecovery,{store}):null;
  const selected=pairedApp?requireCustodyPairedApp(pairedApp,{store}):null;
  if(selected&&!recovery)throw Error('Selected paired claims require private receipt recovery.');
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
  async function selectedListing(req,res,url,session){
    let request;
    try{request=pairedPageRequest(url.searchParams);}catch{return json(res,400,{error:'Invalid pair-token page.'});}
    if(!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=Date.now())return json(res,401,{error:'Sign in with this wallet.'});
    const {wallet,expiresAt}=session,xUserId=await xUserOf(req);
    const kinds=Object.fromEntries(Object.keys(FLAGS).map(kind=>[kind,kind!=='x'&&enabled(kind)&&selected.enabled(kind)]));
    res.setHeader('cache-control','no-store');
    try{
      // Separate clocks and cursors. An explicit receipt continuation never
      // re-scans native assets. An asset continuation never rewinds receipts.
      const assets=request.discovery?await selected.discover(req,{session,xUserId,cursor:request.cursor,programId:programId()}):null;
      let history;
      if(request.receipts){
        try{history=await recovery.listPairedReceipts({wallet,expiresAt,xUserId,cursor:request.cursor});}
        catch{if(!assets)throw Error('Receipt page unavailable.');}
      }
      const generationId=assets?.generationId??history.generationId;
      const pins=await selected.listingPins(req,session),{pairedDeployment}=pins;
      if(await xUserOf(req)!==xUserId||session.expiresAt<=Date.now())return json(res,401,{error:'The claiming account changed.'});
      const receiptScope=pairedListingScope({pins,wallet,xUserId,programId:programId(),generationId,history});
      const receipts=(history?.receipts||[]).filter(row=>enabled(row.kind)).map(row=>({...row,generationId}));
      return json(res,200,{wallet,enabled:true,kinds,pairedFundingMode:'paired-private-v1',pairedDeployment,receiptScope,receiptGeneration:generationId,
        ...(assets?{discovery:assets.discovery,coins:assets.coins,claims:assets.claims.map(row=>projectPairedReceipts(row,receipts))}:{}),
        ...(request.receipts?{receiptItems:receipts,receiptsIncomplete:!history||Boolean(history.nextCursor),nextReceiptCursor:history?.nextCursor??null}:{})});
    }catch{return json(res,503,{error:'Pair-token history changed or is unavailable. Refresh your rewards.'});}
  }
  return async function handlePairedTokenClaims(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/paired-claims') {
      const session = await referralSession(req);
      if (!session?.wallet || session.wallet !== url.searchParams.get('wallet')) return json(res, 401, { error:'Sign in with this wallet to see pair-token rewards.' });
      if (solanaCluster !== 'devnet' || env.FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED !== 'true' || !programId())
        return json(res, 200, { wallet:session.wallet, claims:[], enabled:false });
      if(selected&&(selected.enabled('creator')||selected.enabled('referral')))return selectedListing(req,res,url,session);
      const state = await store.read();
      const xUserId=await xUserOf(req);
      const rows = await listRows({ connection:connectionFactory(solanaRpcUrl, 'confirmed'), programId:programId(), state,
        wallet:session.wallet, xUserId, env });
      const cursor=url.searchParams.get('receiptAfter');
      if(cursor!==null&&!/^[a-f0-9]{64}$/.test(cursor))return json(res,400,{error:'Invalid receipt cursor.'});
      let page={claims:rows};
      if(recovery){
        page={claims:rows.map(row=>projectPairedReceipts(row,[])),receiptsIncomplete:true,nextReceiptCursor:null};
        if(Number.isFinite(session.expiresAt)&&session.expiresAt>Date.now()&&rows.some(row=>enabled(row.kind))){
          try{
            const result=await discoverPairedReceipts({claims:rows,enabled,cursor,
              read:after=>recovery.listPairedReceipts({wallet:session.wallet,expiresAt:session.expiresAt,xUserId,cursor:after})});
            if(!await unchanged(req,session,xUserId))return json(res,401,{error:'The claiming account changed.'});
            const receiptScope=createHash('sha256').update(JSON.stringify([result.receiptGeneration,session.wallet,xUserId])).digest('hex');
            page={...result,receiptScope};
          }catch{/* A missing private history never converts vault funding into a payout. */}
        }
      }
      const {claims}=page;
      const coins = Object.fromEntries(claims.map(row => [row.mint, { name:String(state.launches?.[row.mint]?.name || '').slice(0, 64),
        symbol:String(state.launches?.[row.mint]?.symbol || '').slice(0, 16) }]));
      const kinds=selected?Object.fromEntries(Object.keys(FLAGS).map(kind=>[kind,kind!=='x'&&enabled(kind)&&selected.enabled(kind)]))
        :service?service.executionCapabilities():Object.fromEntries(Object.keys(FLAGS).map(kind => [kind, false]));
      const fresh=selected&&(kinds.creator||kinds.referral);
      return json(res, 200, { wallet:session.wallet, ...page, coins, enabled:true,kinds,
        ...(fresh?{pairedFundingMode:'paired-private-v1'}:
          {executionUnavailable:{code:'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE',error:pairedClaimExecutionError().message}}) });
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
      try{
        const input=await body(req);
        if(selected&&kind!=='x'&&input&&Object.hasOwn(input,'action')&&!Object.hasOwn(input,'recoveryOnly')){
          res.setHeader('cache-control','no-store');
          try{
            const start=await selected.listingPins(req,session),generationId=start.generationId;
            const before=pairedListingScope({pins:start,wallet,xUserId:await xUserOf(req),programId:programId(),generationId});
            const result=await selected.dispatch(req,url,{mint,kind,input,wallet});
            if(result.status!==200)return json(res,result.status,result.body);
            const linked=await xUserOf(req),pins=await selected.listingPins(req,session);
            return json(res,200,pairedPublicEnvelope(result.body,{pins,wallet,xUserId:linked,programId:programId(),generationId,before}));
          }catch{return json(res,503,{error:'Check the saved pair-token original.',originalOnly:true,financialAdmission:false});}
        }
        request=pairedReceiptRequest(input);
      }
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
