import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {deriveMintVaultsV3} from '../mint-router-v3.js';
import {deriveAgencyVaultsV3} from '../agency-mint-router-v3.js';
import {rewardAddresses,rewardReserveAddress} from './automatic-reward-chain.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
export const FINANCIAL_RECONCILIATION_SCOPE='registered-launch-window-sol-vaults';
const address=value=>new PublicKey(value).toBase58();
const exact=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value);
const fresh=(value,now)=>Number.isFinite(Date.parse(value))&&now-Date.parse(value)>=0&&now-Date.parse(value)<=300_000;
export function deriveFinancialVaultRegistry(state,cluster){
 if(cluster!=='devnet')throw Error('SOL vault reconciliation requires Devnet.');
 const launches=Object.values(state.launches||{}).filter(row=>row.onchainVerified&&row.cluster===cluster&&row.pumpFeeRoute?.scope==='per-mint-v3')
  .map(row=>({mint:address(row.mint),programId:address(row.pumpFeeRoute.programId),authority:address(row.pumpFeeRoute.initialAuthority),
   launchSignature:row.signature||row.pumpFeeRoute.transaction,coverageStartSlot:row.slot,agency:row.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined}))
  .sort((a,b)=>a.mint.localeCompare(b.mint));
 const accounts=[];
 for(const launch of launches){
  if(!Number.isSafeInteger(launch.coverageStartSlot)||launch.coverageStartSlot<1||!launch.launchSignature)throw Error('Independent launch floor identity is missing.');
  const base={mint:launch.mint,programId:launch.programId,authority:launch.authority,coverageStartSlot:launch.coverageStartSlot};
  const categories=(launch.agency?deriveAgencyVaultsV3:deriveMintVaultsV3)(launch.programId,launch.mint);
  categories.forEach((vault,category)=>accounts.push({...base,address:String(vault),role:'category-sol-vault',category}));
  const vault=rewardAddresses(launch).vault;
  accounts.push({...base,address:String(vault),role:'reward-vault'});
  accounts.push({...base,address:String(rewardReserveAddress({programId:launch.programId,vault,asset:'SOL'})),role:'reward-sol-reserve'});
 }
 if(accounts.length>1000||new Set(accounts.map(row=>row.address)).size!==accounts.length)throw Error('Registered SOL vault scope is oversized or duplicated.');
 return{launches,accounts,registryHash:createHash('sha256').update(JSON.stringify({cluster,launches,accounts})).digest('hex')};
}
export function publicFinancialReconciliation(state,rewards,cluster,now=Date.now()){
 const base={scope:FINANCIAL_RECONCILIATION_SCOPE,asset:'SOL',currentRpcRecheck:false,
  excludedScopes:['token-assets','recipient-wallets','fee-payers','unregistered-policies'],
  coverage:'Registered V3 category SOL vaults, reward vaults and SOL reserves from independently verified launch slots through each finalized closing bank. Account movements include rent; this is not entitlement or full product reconciliation.'};
 const unavailable=reason=>({...base,status:'unavailable',reason});
 try{
  const registry=deriveFinancialVaultRegistry(state,cluster),w=rewards?.financialReconciliation;
  if(!w||w.schemaVersion!==1||w.cluster!==cluster||w.scope!==base.scope||w.registryHash!==registry.registryHash)return unavailable('No matching trusted SOL vault witness for the current launch registry.');
  if(!fresh(w.checkedAt,now))return unavailable('SOL vault witness is stale or has an invalid observation time.');
  if(!Array.isArray(w.accounts)||w.accounts.length!==registry.accounts.length||new Set(w.accounts.map(row=>row.address)).size!==w.accounts.length)return unavailable('SOL vault witness account coverage differs from the registry.');
  if(!Array.isArray(w.programs)||w.programs.length>1000||new Set(w.programs.map(row=>row.programId)).size!==w.programs.length)return unavailable('Reviewed program evidence unavailable.');
  const programs=new Map(w.programs.map(row=>[row.programId,row]));
  for(const id of new Set(registry.launches.map(row=>row.programId))){
   const proof=programs.get(id),reviewed=configuredDevnetProgram(cluster,id);
   if(!reviewed||proof?.verified!==true||proof.sha256!==reviewed.programDataSha256)return unavailable('Exact reviewed program evidence is unavailable.');
  }
  for(const launch of registry.launches){
   const proof=w.launchProofs?.[launch.mint];
   if(proof?.verified!==true||proof.signature!==launch.launchSignature||proof.slot!==launch.coverageStartSlot)return unavailable('Independent finalized launch floor evidence is unavailable.');
  }
  const rows=new Map(w.accounts.map(row=>[row.address,row]));let verified=0,closing=0n,opening=0n,inflow=0n,outflow=0n,minSlot=Infinity,maxSlot=0,validUntil=Date.parse(w.checkedAt)+300_000;
  for(const expected of registry.accounts){
   const row=rows.get(expected.address);
   const validOpening=row?.accountAbsent===true
    ?row.firstSlot===null&&row.transactionCount===0&&['openingLamports','inflowLamports','outflowLamports','closingLamports'].every(name=>row[name]==='0')
    :Number.isSafeInteger(row?.firstSlot)&&row.firstSlot>=expected.coverageStartSlot&&row.firstSlot<=row.closingSlot;
   if(!row||Object.entries(expected).some(([name,value])=>row[name]!==value)||row.status!=='verified'||row.asset!=='SOL'||row.cluster!==cluster
    ||row.scope!=='complete-finalized-account-history-since-launch'||row.genesisHash!==DEVNET_GENESIS_HASH||!fresh(row.checkedAt,now)||!Number.isSafeInteger(row.closingSlot)||row.closingSlot<expected.coverageStartSlot
    ||!Number.isSafeInteger(row.firstAvailableBlock)||row.firstAvailableBlock<0||row.firstAvailableBlock>expected.coverageStartSlot
    ||!validOpening
    ||!['openingLamports','inflowLamports','outflowLamports','closingLamports'].every(name=>exact(row[name]))
    ||BigInt(row.openingLamports)+BigInt(row.inflowLamports)-BigInt(row.outflowLamports)!==BigInt(row.closingLamports))continue;
   verified++;closing+=BigInt(row.closingLamports);opening+=BigInt(row.openingLamports);inflow+=BigInt(row.inflowLamports);outflow+=BigInt(row.outflowLamports);
   minSlot=Math.min(minSlot,row.closingSlot);maxSlot=Math.max(maxSlot,row.closingSlot);
   validUntil=Math.min(validUntil,Date.parse(row.checkedAt)+300_000);
  }
  const complete=verified===registry.accounts.length&&verified>0;
  const aggregate=complete&&minSlot===maxSlot;
  return{...base,status:complete?'verified':verified?'partial':'unavailable',registryHash:registry.registryHash,checkedAt:w.checkedAt,expectedAccounts:registry.accounts.length,verifiedAccounts:verified,
   validUntil:new Date(validUntil).toISOString(),aggregateStatus:aggregate?'verified-single-closing-bank':'unavailable',
   openingLamports:aggregate?String(opening):null,inflowLamports:aggregate?String(inflow):null,outflowLamports:aggregate?String(outflow):null,closingLamports:aggregate?String(closing):null,
   closingSlotRange:verified?{min:minSlot,max:maxSlot}:null,reason:complete?null:'Some registered SOL vault histories lack complete fresh opening, movement and closing evidence.'};
 }catch{return unavailable('Registered SOL vault identity or witness is invalid.');}
}
export function currentFinancialReconciliation(summary,now=Date.now(),registryHash=summary?.registryHash){
 if(!['verified','partial'].includes(summary?.status))return summary;
 const registryChanged=registryHash!==summary.registryHash;
 if(!registryChanged&&Date.parse(summary.validUntil)>=now)return summary;
 return{...summary,status:'unavailable',verifiedAccounts:0,openingLamports:null,inflowLamports:null,outflowLamports:null,closingLamports:null,
  aggregateStatus:'unavailable',reason:registryChanged?'The current launch registry differs from the cached SOL vault witness.':'The cached SOL vault witness observation has expired.'};
}
