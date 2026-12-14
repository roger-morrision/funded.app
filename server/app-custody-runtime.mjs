// Selected app composition only; all monetary admission stays in private custody.
import assert from 'node:assert/strict';
import {createCustodyResidentClient} from './custody-resident-client.mjs';
import {createCustodyRewardVaultRoutes} from './routes/custody-reward-vault.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
const paths=Object.freeze(['prepare','execute','recover'].map(action=>'/api/custody/reward-vault/'+action));
export function createAppCustodyRuntime(options){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype,'Exact app custody composition required.');
 const keys=['store','generation','walletReferralClient','referralAuth','body','respond'],descriptors=Object.getOwnPropertyDescriptors(options);
 assert(Reflect.ownKeys(descriptors).length===keys.length&&keys.every(name=>descriptors[name]?.enumerable&&Object.hasOwn(descriptors[name],'value')),'Exact app custody data fields required.');
 const {store,generation,walletReferralClient,referralAuth,body,respond}=Object.fromEntries(keys.map(name=>[name,descriptors[name].value])),actual=requireDevnetGenerationAdmission(generation);
 assert(!actual.context.custodyBootstrap&&!actual.context.priceBootstrap&&!actual.context.residentBootstrap&&validateDevnetGenerationCustodyAPISelection(actual.context.env),'Actual selected app custody composition required.');
 const client=createCustodyResidentClient({store,generation});let routes;
 try{if(walletReferralClient)routes=createCustodyRewardVaultRoutes({store,generation,custodyClient:client,walletReferralClient,referralAuth,body,respond});}catch(error){client.stop();throw error;}
 // Without the separately configured identity service there are no public
 // custody routes. Session cache fields cannot select a substitute identity.
 return Object.freeze({
  publicPost:pathname=>Boolean(routes&&paths.includes(pathname)),
  handle:(req,res,url)=>routes?routes.handle(req,res,url):Promise.resolve(false),
  stop(){routes?.stop();client.stop();},
  async drain(){await routes?.drain();await client.drain();},
 });
}
