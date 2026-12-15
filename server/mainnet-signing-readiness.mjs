import assert from 'node:assert/strict';
import {readMainnetLaunchContext} from './mainnet-launch-context.mjs';
import {validateProductionConversionConfig} from './production-conversion-runtime.mjs';

// Implementation inventory, never deployment admission or a signing capability.
// Reviewed Standard/native preparation and exact-original registration are
// implemented separately from application signature collection and transport.
// Their exact release, policy and operational admission remain required.
export function mainnetExecutionSupport(){return{
 launchSubmission:'not-implemented',
 launchPreparation:'implemented-unsigned-standard-native-unadmitted',
 launchRegistration:'implemented-exact-original-unadmitted',
 launchSignatureAssembly:'implemented-offline-independent-fragments-library-only',
 launchSignatureHandoff:'implemented-durable-cumulative-library-unadmitted',
 launchOriginalTransport:'implemented-durable-single-send-library-unadmitted',
 launchApplicationRoutes:'prepare-handoff-recover-register-http-blocked',
 launchApplicationStore:'startup-owned-isolated-postgres-unadmitted',
 // The route has no browser or custody signing issuer and cannot send.
 launchSignatureCollection:'not-implemented',launchTransport:'not-implemented',
 applicationSignerService:'devnet-only',priceSignerService:'devnet-only',
 mainnetBuybackPriceService:'implemented-separate-runtime-unadmitted',
 mainnetBuybackExecution:'not-admitted-or-live-certified',
 tokenConversion:'separate-purpose-built-production-runtime',
 communitySnapshotApproval:'manual-offline-upgrade-owner',
 signingEnabled:false,financialAdmission:false,activationAuthorized:false,
};}

// Reuse the existing conversion validator. Public configuration checks cannot
// prove file custody, latest journals, physical deployment or service activation.
export function assessMainnetConversionConfiguration({conversion,release,operator,priceSigner}){
 const disabled={filesVerified:false,liveRuntimeAdmitted:false,signingEnabled:false};
 if(!conversion)return{status:'not-supplied',...disabled};
 try{
  assert.deepEqual(conversion.deployment?.release,release,'Conversion release differs from the public program context.');
  validateProductionConversionConfig(conversion);
  const {policy,spec}=conversion.deployment;
  assert.equal(policy.authority,String(operator),'Conversion operator differs from the finalized router.');
  assert.equal(policy.priceSigner,String(priceSigner),'Conversion price signer differs from finalized activation.');
  return{status:'configuration-valid',role:spec.role,mode:spec.mode,sourceRevision:conversion.sourceRevision,...disabled};
 }catch{return{status:'blocked',reason:'Exact reviewed conversion policy, selected roles, source and operational configuration are required.',...disabled};}
}

// A full public account proof is shared with launch readiness: actual finalized
// program/ProgramData bytes, loader/upgrade owner, genesis, router, guardian,
// price activation, assets/revision, agency policy and warmed lookup tables.
// No credential reader, signer factory, token loader or mutation is accepted.
export async function readMainnetSigningReadiness({connection,env,release,store,conversion}){
 const publicContext=await readMainnetLaunchContext({connection,env,release,store});
 return{status:'public-prerequisites-verified',scope:'read-only-public-context-and-optional-offline-config-only',
  publicContext,executionSupport:mainnetExecutionSupport(),
  conversion:assessMainnetConversionConfiguration({conversion,release,operator:publicContext.operator,priceSigner:publicContext.priceSigner}),
  liveRuntimeAdmitted:false,signingEnabled:false,financialAdmission:false,activationAuthorized:false};
}
