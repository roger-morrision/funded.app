import {allowedAuthOrigin} from '../x-auth.mjs';

export function createAppTradeReferralRoutes({service,referralSession,body,respond,env={},cluster,store,clientKey}){
 const json=(...args)=>{respond(...args);return true;};
 return async function handleAppTradeReferralRoutes(req,res,url){
  if(!url.pathname.startsWith('/api/trade-referrals/'))return false;
  res.setHeader('cache-control','no-store');
  try{
   if(cluster!=='devnet')return json(res,503,{error:'App trading-fee referrals require Devnet.'});
   if(req.method==='POST'){
    if(!allowedAuthOrigin(req,env.CORS_ORIGIN||env.PUBLIC_APP_URL))return json(res,403,{error:'Start this request from the app origin.'});
    const client=typeof clientKey==='function'?clientKey(req):req.socket?.remoteAddress||'unknown';
    if(!await store.chargeRpcRate(`trade-referrals:${client}`,1,30,Math.floor(Date.now()/60000)))return json(res,429,{error:'Too many trading referral requests. Retry shortly.'});
   }
   const claimPath=/^\/api\/trade-referrals\/claims\/([^/]+)\/([1-3])$/.exec(url.pathname);
   if(req.method==='GET'&&url.pathname==='/api/trade-referrals/claims'){
    const session=await referralSession(req),wallet=url.searchParams.get('wallet');
    if(!session?.wallet)return json(res,401,{error:'Sign in with your wallet to view referral claims.'});
    if(wallet!==session.wallet)return json(res,403,{error:'Referral claims belong to the signed-in wallet.'});
    return json(res,200,await service.claims(wallet));
   }
   if(req.method!=='POST')return json(res,405,{error:'Method not allowed.'});
   const input=await body(req)||{};
   if(url.pathname==='/api/trade-referrals/quote'){
    const session=await referralSession(req);
    if(!session?.wallet)return json(res,401,{error:'Sign in with your trading wallet before requesting a fee quote.'});
    if(session.wallet!==input.trader)return json(res,403,{error:'Trade quotes belong to the signed-in wallet.'});
    return json(res,200,await service.quote(input));
   }
   if(url.pathname==='/api/trade-referrals/record')return json(res,200,await service.record({quoteId:input.quoteId,signature:input.signature}));
   if(claimPath){
    const session=await referralSession(req);
    if(!session?.wallet)return json(res,401,{error:'Sign in with your wallet to claim referral commissions.'});
    if(input.wallet!==undefined&&input.wallet!==session.wallet)return json(res,403,{error:'Referral claims belong to the signed-in wallet.'});
    const result=await service.claim({wallet:session.wallet,quoteId:claimPath[1],level:Number(claimPath[2]),walletSignedTransaction:input.walletSignedTransaction});
    return json(res,['verification-pending','awaiting-wallet-signature'].includes(result.status)?202:200,result);
   }
   return json(res,404,{error:'Trading referral endpoint not found.'});
  }catch(error){return json(res,error.status||503,{error:String(error.message||'Trading referrals are unavailable.').slice(0,250),...(error.code?{code:error.code}:{})});}
 };
}
