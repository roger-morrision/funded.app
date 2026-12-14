// Display/cache hints only. Private proof and graph admission stay on the server.
import bs58 from 'bs58';
import {normalizeReferralCode} from '../../../referral-program.js';
import {readReferralAttribution,writeReferralAttribution,clearReferralAttribution} from './attribution-storage.js';
const plain=value=>{
 if(!value||Object.getPrototypeOf(value)!==Object.prototype)return null;
 const fields=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(fields).some(k=>typeof k!=='string'||!fields[k].enumerable||!Object.hasOwn(fields[k],'value')))return null;
 return Object.fromEntries(Object.entries(fields).map(([k,d])=>[k,d.value]));
};
const walletKey=value=>typeof value==='string'&&bs58.decode(value).length===32&&bs58.encode(bs58.decode(value))===value;
export function walletReferralState(value,wallet){
 try{
  const data=plain(value),records=plain(data?.walletReferral),registration=plain(records?.registration),attribution=plain(records?.attribution);
  if(!data||data.authenticated!==true||data.wallet!==wallet||!walletKey(wallet)||registration?.wallet!==wallet||attribution?.wallet!==wallet)return null;
  if(typeof registration.code!=='string'||(attribution.inviterCode!==null&&typeof attribution.inviterCode!=='string'))return null;
  const code=normalizeReferralCode(registration.code);
  if(!code||typeof registration.createdAt!=='string'||attribution.lock!=='first-touch'||attribution.status!=='active'||typeof attribution.capturedAt!=='string')return null;
  const result={registration:{wallet,code,createdAt:registration.createdAt},attribution:null};
  if(attribution.lockedNone===true){if(attribution.inviterWallet!==null||attribution.inviterCode!==null||attribution.source!=null)return null;return result;}
  const inviterCode=normalizeReferralCode(attribution.inviterCode);
  if(attribution.lockedNone!==false||!inviterCode||inviterCode===code||!walletKey(attribution.inviterWallet)||attribution.inviterWallet===wallet||(attribution.source!==undefined&&typeof attribution.source!=='string'))return null;
  result.attribution={wallet,code:inviterCode,directInviterCode:inviterCode,inviterWallet:attribution.inviterWallet,capturedAt:attribution.capturedAt,lock:'first-touch',status:'active',...(attribution.source?{source:attribution.source}:{})};return result;
 }catch{return null;}
}
export function cacheWalletReferralState(appState,data,wallet){
 const state=walletReferralState(data,wallet);if(!state)return false;
 try{localStorage.setItem(`${appState.REFERRAL_SERVER_KEY_PREFIX}${wallet}`,JSON.stringify(state.registration));localStorage.setItem(`funded.app.referral.code.${wallet}`,state.registration.code);}catch{}
 const current=readReferralAttribution(appState.APP_REFERRAL_KEY);
 if(state.attribution){
  const source=state.attribution.source||(current?.code===state.attribution.code&&(!current.wallet||current.wallet===wallet)?current.source:null)||'direct';
  writeReferralAttribution(appState.APP_REFERRAL_KEY,{...state.attribution,source,serverVerified:true});
 }else if(!current?.wallet||current.wallet===wallet)clearReferralAttribution(appState.APP_REFERRAL_KEY);
 appState.updateReferralLink?.();return true;
}
