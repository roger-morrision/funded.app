// Legacy price signing cannot enter a selected generation through dependency
// destructuring, an empty caller env, or the separate price selector.
import {getDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
const selectors=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','FUNDED_DEVNET_GENERATION_RESIDENT','FUNDED_DEVNET_GENERATION_PRICE_RESIDENT'];
const refuse=()=>{throw Object.assign(new Error('Selected Devnet generation requires its independent owned price producer; legacy price signing is unavailable.'),{status:503,code:'DEVNET_GENERATION_LEGACY_PRICE_UNAVAILABLE'});};
function selected(env){
 if(!env||typeof env!=='object')return false;
 for(let value=env;value;value=Object.getPrototypeOf(value))if(selectors.some(name=>Object.getOwnPropertyDescriptor(value,name)))return true;
 return false;
}
export function refuseSelectedLegacyPriceSigner(options){
 if(getDevnetGenerationAdmission()||selected(process.env))refuse();
 if(!options||typeof options!=='object')return;
 const fields=Object.getOwnPropertyDescriptors(options),env=fields.env;
 if(env&&!Object.hasOwn(env,'value')||['generationAdmission','generation','resident','priceResident','policy','custodyResident'].some(name=>Object.hasOwn(fields,name)))refuse();
 if(env&&selected(env.value))refuse();
}
