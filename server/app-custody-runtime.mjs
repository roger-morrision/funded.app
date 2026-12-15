// Selected app composition only; all monetary admission stays in private custody.
import assert from 'node:assert/strict';
import {createCustodyPairedApp} from './custody-paired-app.mjs';
import {createCustodyResidentClient} from './custody-resident-client.mjs';
import {createSelectedTradeReferralRoutes} from './routes/custody-trade-referrals.mjs';
import {standardLaunchActions} from './custody-launch-client.mjs';
import {promotionLaunchActions} from './custody-launch-promotion-client.mjs';
import {createCustodyPromotionLaunchRoutes} from './routes/custody-promotion-launch.mjs';
import {createCustodyRewardVaultRoutes} from './routes/custody-reward-vault.mjs';
import {createCustodyStandardClaims,directClaimPath} from './routes/custody-standard-claims.mjs';
import {createCustodySettlementRoutes} from './routes/custody-v3-settlement.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
const paths=Object.freeze(['/api/airdrops/claims/prepare','/api/trade-referrals/quote','/api/trade-referrals/record',...['prepare','execute','recover'].map(action=>'/api/custody/reward-vault/'+action),...standardLaunchActions.map(action=>'/api/custody/standard-launch/'+action)]);
export function createAppCustodyRuntime(options){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact app custody composition required.');
 const keys=['store','generation','walletReferralClient','referralAuth','body','respond'],descriptors=Object.getOwnPropertyDescriptors(options);
 assert(Reflect.ownKeys(descriptors).length===keys.length&&keys.every(name=>descriptors[name]?.enumerable&&Object.hasOwn(descriptors[name],'value')),'Exact app custody data fields required.');
 const {store,generation,walletReferralClient,referralAuth,body,respond}=Object.fromEntries(keys.map(name=>[name,descriptors[name].value])),actual=requireDevnetGenerationAdmission(generation);
 assert(!actual.context.custodyBootstrap&&!actual.context.priceBootstrap&&!actual.context.residentBootstrap&&validateDevnetGenerationCustodyAPISelection(actual.context.env),'Actual selected app custody composition required.');
 const client=createCustodyResidentClient({store,generation});let routes,settlement,trade,claims,pairedApp,promotion;
 try{
  settlement=createCustodySettlementRoutes({store,generation,custodyClient:client,body,respond});
  if(walletReferralClient)pairedApp=createCustodyPairedApp({store,generation,custodyClient:client,walletReferralClient,referralAuth});
  if(walletReferralClient)claims=createCustodyStandardClaims({store,generation,custodyClient:client,walletReferralClient,referralAuth,body,respond});
  if(walletReferralClient)trade=createSelectedTradeReferralRoutes({store,generation,walletReferralClient,referralAuth,body,respond});
  if(walletReferralClient)routes=createCustodyRewardVaultRoutes({store,generation,custodyClient:client,walletReferralClient,referralAuth,body,respond});
  if(walletReferralClient&&actual.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED==='true')promotion=createCustodyPromotionLaunchRoutes({store,generation,custodyClient:client,walletReferralClient,referralAuth,body,respond});
 }catch(error){pairedApp?.stop();promotion?.stop();claims?.stop();trade?.stop();settlement?.stop();client.stop();throw error;}
 // Without the separately configured identity service there are no public
 // custody routes. Session cache fields cannot select a substitute identity.
 return Object.freeze({
  pairedRecovery:walletReferralClient?client.pairedRecovery:null,pairedApp:pairedApp??null,
  claimMode(state,mint){
   if(!claims)return null;
   generation.assertStoreBindings({store});
   const g=actual.policy.generation,descriptor=generation.publicDescriptor();
   const source=state.devnetGenerationSources?.['protected-v3-launch:'+mint],launch=state.launches?.[mint];
   return source?.key?.kind==='protected-v3-launch'&&source.key.mint===mint
    &&source.binding?.generationId===g.generationId&&source.binding.generationIdentityDigest===descriptor.generationIdentityDigest
    &&Number.isSafeInteger(source.native?.slot)&&source.native.slot>g.baseline.slot
    &&launch?.cluster==='devnet'&&launch.onchainVerified===true&&launch.marketingAgency?.version===MARKETING_AGENCY_POLICY.version
    &&launch.pumpFeeRoute?.scope==='per-mint-v3'&&launch.pumpFeeRoute.programId===g.deployment.programId
    &&launch.pumpFeeRoute.initialAuthority===g.deployment.authority?'standard-v3-claim':null;
  },
  publicPost:pathname=>Boolean(routes&&(paths.includes(pathname)||directClaimPath(pathname))||promotion&&promotionLaunchActions.some(action=>pathname==='/api/custody/promotion-launch/'+action)),
  handle:async(req,res,url)=>await settlement.handle(req,res,url)||await claims?.handle(req,res,url)||await trade?.handle(req,res,url)||await promotion?.handle(req,res,url)||(routes?routes.handle(req,res,url):false),
  stop(){pairedApp?.stop();promotion?.stop();claims?.stop();trade?.stop();settlement.stop();routes?.stop();client.stop();},
  async drain(){await pairedApp?.drain();await promotion?.drain();await claims?.drain();await trade?.drain();await settlement.drain();await routes?.drain();await client.drain();},
 });
}
