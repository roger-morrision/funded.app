// Remembers, per wallet, which claims were approved and are still being sent or confirmed,
// so the page shows "Claim in progress" (also after a reload) instead of asking for another
// click. The marker only changes what is shown: claiming again is always safe, because the
// server resumes the same claim and never prepares a second one while the first can land.
const KEY='funded.claims-in-progress.v1';
export const CLAIM_PROGRESS_TTL_MS=5*60_000;
const storageOf=storage=>storage??globalThis.localStorage;
const id=({kind,wallet,key})=>[kind,wallet,key].join(':');
function read(storage,now){
  try{
    const saved=JSON.parse(storageOf(storage)?.getItem(KEY)||'{}');
    return Object.fromEntries(Object.entries(saved&&typeof saved==='object'?saved:{}).filter(([,at])=>Number.isFinite(at)&&now-at<CLAIM_PROGRESS_TTL_MS));
  }catch{return {};}
}
function write(storage,value){try{storageOf(storage)?.setItem(KEY,JSON.stringify(value));}catch{/* Display only. */}}
export function markClaimInProgress(claim,{storage,now=Date.now()}={}){const saved=read(storage,now);saved[id(claim)]=now;write(storage,saved);}
export function clearClaimInProgress(claim,{storage,now=Date.now()}={}){const saved=read(storage,now);delete saved[id(claim)];write(storage,saved);}
export function claimInProgress(claim,{storage,now=Date.now()}={}){return Object.hasOwn(read(storage,now),id(claim));}
// Right after an approval the button waits; later it offers "Claim again", which resumes.
export const CLAIM_PROGRESS_LOCK_MS=90_000;
export function claimProgressLocked(claim,{storage,now=Date.now()}={}){const at=read(storage,now)[id(claim)];return Number.isFinite(at)&&now-at<CLAIM_PROGRESS_LOCK_MS;}
