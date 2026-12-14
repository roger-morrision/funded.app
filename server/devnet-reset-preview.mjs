// Owner-authorized Devnet data reset preview. This is HTTP availability only;
// it supplies no financial admission, signer handle or worker heartbeat.
export function requireDevnetResetPreview(env=process.env){
 const flag=env.FUNDED_DEVNET_RESET_PREVIEW;
 if(flag===undefined||flag==='false')return false;
 if(flag!=='true'||env.SOLANA_CLUSTER!=='devnet'||env.VITE_SOLANA_CLUSTER!=='devnet'||env.FUNDED_API_ONLY!=='true')
  throw Error('Devnet reset preview requires literal devnet server/browser clusters and FUNDED_API_ONLY=true.');
 const signing=Object.keys(env).find(name=>/(?:SECRET_KEY|PRIVATE_KEY|KEYPAIR(?:_PATH)?)(?:_FILE)?$|(?:^|_)SIGNER(?:_|$)/.test(name)&&String(env[name]??'').trim());
 if(signing)throw Error(`Devnet reset preview refuses signing/custody configuration (${signing}).`);
 return true;
}

export function devnetResetPreviewReport(env=process.env){
 return {cluster:'devnet',build:env.FUNDED_BUILD_ID||null,status:'degraded',resetPreview:true,ready:false,
  financialAdmission:false,mainnetActivationAuthorized:false,signingEnabled:false,transportAllowed:false,
  scope:'devnet-reset-preview',reasons:['Devnet testing reset preview. Financial actions are unavailable.'],
  settlementVerified:false,settlementEvidence:{verified:false,scope:'all-recorded-v3-collections',status:'unavailable',reason:'devnet-reset-preview'}};
}

// These GET surfaces either create/consume authentication state, invoke signer
// getters, or can start financial preparation/recovery. Ordinary public reads
// continue through the existing router; this gate never substitutes balances.
const ACTION_GET=/^\/api\/(?:admin|auth|mobile-wallet|dev-wallet|solana|keeper|daily-bonus|airdrops|trade-referrals|pair-launch)(?:\/|$)|^\/api\/x\/oauth(?:\/|$)|^\/api\/tokens\/[^/]+\/(?:v3(?:-|\/)|developer(?:-|\/)|community(?:-|\/)|paired-claim(?:\/|$))/;
export function createDevnetResetPreviewBoundary({env=process.env,handle}){
 if(!requireDevnetResetPreview(env))return handle;
 const boundary=(req,res)=>{
  let path;
  try{path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(path.includes('%'))throw Error('Ambiguous URL');}catch{path=null;}
  if(!['GET','HEAD'].includes(req.method)||path===null||ACTION_GET.test(path)){
   res.writeHead(503,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','connection':'close'});
   res.end(JSON.stringify({...devnetResetPreviewReport(env),error:'Devnet testing preview is read-only. This action is unavailable.'}));return;
  }
  return handle(req,res);
 };
 return Object.defineProperties(boundary,{stop:{value:()=>{}},drain:{value:async()=>{}},closeTransports:{value:async()=>{}}});
}
export function refuseDevnetResetPreviewTransport(_req,socket){
 socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}
export const devnetResetPreviewIdle=()=>({stop(){},async drain(){}});
