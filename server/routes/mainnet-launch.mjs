import {allowedAuthOrigin} from '../x-auth.mjs';
import {createMainnetLaunchRuntime} from '../mainnet-launch-runtime.mjs';

// Dispatch after both network-write policy and API authorization in index.
export function createMainnetLaunchApplication(options){
  const runtime=createMainnetLaunchRuntime(options);
  if(!runtime)return null;
  const {start,stop,drain,close}=runtime;
  return Object.freeze({start,stop,drain,close,handle:createMainnetLaunchRoutes(runtime,options)});
}

const refusal=code=>Object.assign(Error('Launch request denied.'),{code});
const failures=new Map([
  ['LAUNCH_SESSION',[401,'Sign in again with the original creator wallet.']],
  ['LAUNCH_OWNER',[403,'The creator must match the signed-in wallet.']],
  ['LAUNCH_NOT_FOUND',[404,'Launch original unavailable.']],
  ['LAUNCH_UNAVAILABLE',[503,'Mainnet launch unavailable.']],
  ['PROCESS_ADMISSION_CLOSED',[503,'Mainnet launch unavailable.']],
]);

function createMainnetLaunchRoutes(runtime,{referralSession,body,respond}){
  return async(req,res,url)=>{
    const match=/^\/api\/mainnet-launch\/(prepare|handoff|recover|register)$/.exec(url.pathname);
    if(!match)return false;
    const send=(status,data)=>{respond(res,status,data);return true;};
    if(req.method!=='POST')return send(405,{error:'Method not allowed.'});
    if(!allowedAuthOrigin(req,runtime.origin))return send(403,{error:'Launch origin refused.'});
    const action=match[1];
    const authorize=async()=>{
      const session=await referralSession(req);
      if(!session?.wallet||!Number.isSafeInteger(session.createdAt)||session.createdAt>Date.now()
        ||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=Date.now())throw refusal('LAUNCH_SESSION');
      const {wallet,createdAt,expiresAt}=session;
      const checkSession=async()=>{
        const current=await referralSession(req);
        if(current?.wallet!==wallet||current.createdAt!==createdAt||current.expiresAt!==expiresAt||expiresAt<=Date.now())
          throw refusal('LAUNCH_SESSION');
      };
      const request=structuredClone(await body(req));
      if(action==='prepare'&&request?.creator!==wallet)throw refusal('LAUNCH_OWNER');
      await checkSession();
      return {wallet,request,checkSession};
    };
    let result;
    try{result=await runtime.execute(action,authorize);}
    catch(error){
      const [status,message]=failures.get(error.code)??[409,'Launch not acknowledged. Recover the original before retrying.'];
      return send(status,{error:message});
    }
    return send(200,result);
  };
}
