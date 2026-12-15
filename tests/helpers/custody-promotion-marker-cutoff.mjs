// Storage-boundary fixture only. The synthetic marker is not a creator,
// capacity or native proof. Replace just the two producer guards on this
// private module URL. Normal imports keep the actual production guards.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {custodyHash} from '../../server/custody-native-costs.mjs';

const url=new URL('../../server/postgres/custody-preparations.mjs?promotion-marker-cutoff',import.meta.url).href;
const guard='data:text/javascript,'+encodeURIComponent(`
 const workSet=new WeakSet(),capacity=Object.freeze({});
 export function requireLaunchWalletMutation(work){
  if(!workSet.has(work))throw Error('Scoped marker test only');
  return 'standard-send';
 }
 export function requireStandardVaultCapacity(value){if(value!==capacity)throw Error('Wrong marker fixture');}
 export function transition(marker,times){
  const work=({row,databaseNow})=>{
   times.push(databaseNow);
   return row?{row}:{row:marker,capacity};
  };
  workSet.add(work);return work;
 }
`);
const hook=registerHooks({resolve(name,context,next){
 if(context.parentURL===url&&['../custody-reservation-journal.mjs','../custody-launch-wallet.mjs'].includes(name))return{shortCircuit:true,url:guard};
 return next(name,context);
}});
let storage,producer;
try{storage=await import(url);producer=await import(guard);}finally{hook.deregister();}

export function markerFixture(pool,deadline,{label='paid',standard=false}={}){
 const walletPreparationId=custodyHash({label}),kind=standard?'standard-v3-launch-send':'promotion-v3-launch-send';
 const fields={version:1,walletPreparationId,binding:{genesisHash:'synthetic-genesis',authority:'synthetic-authority'},
  mint:'synthetic-mint',messageHash:custodyHash({label,message:true}),wireHash:custodyHash({label,wire:true}),signature:'synthetic-creator-signature'};
 const consentId=custodyHash({kind:'promotion-v3-launch-consent',walletPreparationId});
 const consent={...fields,kind:'promotion-v3-launch-consent',preparationId:consentId,reviewExpiresAt:deadline,reviewFacts:{reviewExpiresAt:deadline}};
 const marker={...fields,kind,preparationId:custodyHash({...fields,kind}),maximumAuthorityDebitLamports:'10000',...(standard?{}:{consentId})};
 const times=[],noop=()=>{},repo=storage.createCustodyPreparationRepository({pool,ensureReady:noop,assertOwned:noop,assertArchiveOwned:noop,assertIsolation:noop,onPoison:noop});
 const submit=async()=>{
  const result=await repo.transact({preparationId:marker.preparationId},producer.transition(marker,times));
  const snapshot=storage.requireCustodyPreparationCommit(result.receipt,repo);
  assert.deepEqual(snapshot.row,marker);
  return snapshot.row;
 };
 return{marker,consent,times,submit};
}
