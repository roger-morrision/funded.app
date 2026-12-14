import {getDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
const selected=env=>env&&['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT','FUNDED_DEVNET_GENERATION_CUSTODY_API','FUNDED_DEVNET_GENERATION_OPERATOR'].some(name=>{
 const descriptor=Object.getOwnPropertyDescriptor(env,name);return descriptor&&(!('value' in descriptor)||descriptor.value!==undefined);
});
export const hasSelectedDevnetGeneration=env=>Boolean(getDevnetGenerationAdmission()||selected(process.env)||selected(env));
export function refuseSelectedLegacySigner(env){
 if(hasSelectedDevnetGeneration(env))throw Object.assign(new Error('Selected Devnet generation requires its owned resident custody producer; legacy key loaders and generic signers are unavailable.'),{status:503,code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});
}
