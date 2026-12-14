// Pure identity geometry. A hash never grants storage, signing or transport.
import {custodyHash} from './custody-native-costs.mjs';
export function custodyAliasKey(request,economicAlias=null){
 return economicAlias?custodyHash({domain:'custody-economic-unit-v1',generationId:request.generationId,generationIdentityDigest:request.generationIdentityDigest,genesisHash:request.genesisHash,authority:request.authority,economicAlias}):custodyHash({domain:'custody-alias-v1',generationId:request.generationId,generationIdentityDigest:request.generationIdentityDigest,family:request.family,intentId:request.intentId,phase:request.phase});
}
