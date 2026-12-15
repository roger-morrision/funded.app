import {agencyDeliveryHash} from './agency-promotion-proof.mjs';

// This validates a provider observation against the saved action. It does not
// create authenticated provider provenance or a custody billing permission.
export function requireExactAgencyPromotionDelivery(delivery,{postId,text,createdAt,now}){
  const hash=agencyDeliveryHash(delivery),postedAt=Date.parse(delivery.createdAt),queuedAt=Date.parse(createdAt);
  if(typeof postId!=='string'||delivery.id!==postId||delivery.text!==text
    ||!Number.isSafeInteger(queuedAt)||!Number.isSafeInteger(now)
    ||Math.floor(postedAt/1000)<Math.floor(queuedAt/1000)||postedAt>now+30000)
    throw new Error('Agency delivery post identity, exact text or timestamp differs from its saved promotion.');
  return hash;
}
