import {cosignLaunchRouter} from '../launch-router-cosign.mjs';
import {selectDevnetGenerationAdmission} from '../devnet-generation-admission.mjs';

// POST /api/launch-router-cosign {message:<base64>, mint}. Devnet only: Mainnet
// launching is disabled, so the route refuses there.
export function createLaunchRouterCosignRoute({solanaCluster,body,v3AuthorityKeypair,v3LaunchConfig,respond,store,generation}) {
  return async function handleLaunchRouterCosign(req,res,url) {
    if(req.method!=='POST'||url.pathname!=='/api/launch-router-cosign')return false;
    if(solanaCluster!=='devnet'){respond(res,403,{error:'Launch co-signing is unavailable for this configuration.'});return true;}
    try {
      const input=await body(req),selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();await selected.requireRouterInitialization({mint:input.mint,messageBase64:input.message,preparationId:input.preparationId});}
      const config=await v3LaunchConfig();
      if(!config.ready||!config.programId||!config.protocolSplit){respond(res,503,{error:'The V3 launch configuration is not ready.'});return true;}
      const signer=v3AuthorityKeypair();
      if(!signer||signer.publicKey.toBase58()!==config.initialAuthority){respond(res,503,{error:'The router authority signer does not match the launch configuration.'});return true;}
      respond(res,200,await cosignLaunchRouter({messageBase64:input.message,mint:String(input.mint||''),
        programId:config.programId,protocolSplit:config.protocolSplit,signer}));
    } catch(error) {
      respond(res,Number.isInteger(error?.status)?error.status:400,{error:error?.status?error.message:'Invalid co-sign request.'});
    }
    return true;
  };
}
