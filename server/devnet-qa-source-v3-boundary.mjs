import{PublicKey}from'@solana/web3.js';
import{v3BuybackNextOrder}from'./v3-buyback-orders.mjs';
import{getQaSourceAdmission}from'./devnet-qa-source-admission.mjs';
import{enterQaSourceRequest,captureQaSourceResponse,finishQaSourceResponse}from'./devnet-qa-source-http-gate.mjs';
import{matchXBatchClaimPath}from'./routes/v3-x-batch-claim-jobs.mjs';
// Wrap the actual dispatcher, preserving default-off dependency identity and
// internal X funding body identity. All callbacks remain server-owned only.
export function createQaSourceV3Boundary(dependencies,admission=getQaSourceAdmission({env:dependencies.env||process.env})){
 if(!admission)return{dependencies,wrap:handler=>handler};
 const bodies=new WeakMap(),responseRequests=new WeakMap(),originalBody=dependencies.body;
 const body=req=>{if(!bodies.has(req))bodies.set(req,Promise.resolve(originalBody(req)).then(value=>value===req.internalInput?value:structuredClone(value)));return bodies.get(req);};
 const scoped={...dependencies,body,respond:(res,status,data)=>{const req=responseRequests.get(res);if(req)captureQaSourceResponse(req,status,data);dependencies.respond(res,status,data);}};
 return{dependencies:scoped,wrap:handler=>async(req,res,url)=>{
  if(req.method!=='POST'||matchXBatchClaimPath(url.pathname)?.[2]==='status')return handler(req,res,url);
  let mint,kind='disbursement',sourceSignature=null;
  const token=url.pathname.match(/^\/api\/tokens\/([^/]+)\//);
  if(token){try{mint=new PublicKey(decodeURIComponent(token[1])).toBase58();}catch{return handler(req,res,url);}const buy=url.pathname.match(/\/v3-buyback\/([^/]+)$/),settle=url.pathname.match(/\/v3-settlement\/([^/]+)$/);if(buy||settle){kind=buy?'buyback':'settlement';sourceSignature=decodeURIComponent((buy||settle)[1]);}}
  else if(['/api/keeper/settle-v3','/api/keeper/disburse-v3','/api/keeper/disburse-v3-batch'].includes(url.pathname)){
   if(!dependencies.requireAuthorized(req,res))return true;const input=await body(req);try{mint=new PublicKey(String(input?.mint||'')).toBase58();}catch{return handler(req,res,url);}if(url.pathname==='/api/keeper/settle-v3'){kind='settlement';sourceSignature=String(input.collectionSignature||'');}
  }
  if(mint!==admission.mint)return handler(req,res,url);
  try{await enterQaSourceRequest({req,admission,mint,kind,sourceSignature,findOriginal:state=>kind==='buyback'?v3BuybackNextOrder(state,sourceSignature).row:kind==='settlement'&&state.v3Settlements?.[sourceSignature]?.settlementSignature?{signature:state.v3Settlements[sourceSignature].settlementSignature}:null});}
  catch{dependencies.respond(res,409,{status:'qa-source-isolation',mint,error:'Selected source admission is owned, unresolved, or outside its finite lease. Reconcile the exact original; no new financial operation was admitted.'});return true;}
  responseRequests.set(res,req);try{return await handler(req,res,url);}finally{await finishQaSourceResponse(req);responseRequests.delete(res);}
 }};
}
