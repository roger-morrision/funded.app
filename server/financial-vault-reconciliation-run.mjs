import {PublicKey} from '@solana/web3.js';
import {readProgramDataEvidence} from './automatic-reward-chain.mjs';
import {verifyPumpLaunch} from './launch-verification.mjs';
import {mapBounded} from './bounded-map.mjs';
import {reconcileFinalizedAccountHistory,createFinalizedAccountReconciliationContext,recheckFinalizedAccountReconciliationContext} from './financial-account-reconciliation.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {deriveFinancialVaultRegistry,FINANCIAL_RECONCILIATION_SCOPE} from './financial-vault-reconciliation.mjs';
import {withFinalizedTransactionCache} from './finalized-transaction-cache.mjs';

// Offline operator entry point. No signer, payout callback or transaction send.
export async function buildFinalizedSolVaultWitness({state,connection,maxPages=10,pageSize=100,accountConcurrency=6,
 verifyLaunch=verifyPumpLaunch,readProgramEvidence=readProgramDataEvidence,reconcile=reconcileFinalizedAccountHistory,now=Date.now}){
 if(!Number.isSafeInteger(accountConcurrency)||accountConcurrency<1||accountConcurrency>8)throw Error('Account reconciliation concurrency must be between one and eight.');
 connection=withFinalizedTransactionCache(connection);
 const context=await createFinalizedAccountReconciliationContext({connection,cluster:'devnet'});
 const registry=deriveFinancialVaultRegistry(state,'devnet'),programs=[];
 for(const id of new Set(registry.launches.map(row=>row.programId))){
  const reviewed=configuredDevnetProgram('devnet',id);
  if(!reviewed)throw Error('A registered program lacks a reviewed Devnet bytecode identity.');
  const evidence=await readProgramEvidence(connection,new PublicKey(id));
  if(!evidence.account?.executable||evidence.sha256!==reviewed.programDataSha256)throw Error('Registered program bytecode differs from the reviewed Devnet release.');
  programs.push({programId:id,sha256:evidence.sha256,verified:true});
 }
 const launchProofs=new Map(await mapBounded(registry.launches,2,async launch=>{
  try{
   const proof=await verifyLaunch({connection,mint:launch.mint,signature:launch.launchSignature,commitment:'finalized',cluster:'devnet'});
   if(!proof.onchainVerified||proof.mint!==launch.mint||proof.signature!==launch.launchSignature||proof.slot!==launch.coverageStartSlot)throw Error('Launch floor changed.');
   return[launch.mint,{verified:true,signature:proof.signature,slot:proof.slot}];
  }catch{return[launch.mint,{verified:false}];}
 }));
 const accounts=await mapBounded(registry.accounts,accountConcurrency,async account=>{
  if(!launchProofs.get(account.mint)?.verified)return{...account,status:'unavailable',reason:'independent-finalized-launch-proof-unavailable'};
  return{...account,...await reconcile({connection,address:account.address,cluster:'devnet',coverageStartSlot:account.coverageStartSlot,maxPages,pageSize,context})};
 });
 // Re-prove the pin at publication time; a long history scan cannot silently
 // carry a program identity forward through an upgrade.
 for(const proof of programs){
  const evidence=await readProgramEvidence(connection,new PublicKey(proof.programId));
  if(!evidence.account?.executable||evidence.sha256!==proof.sha256)throw Error('Program identity changed during reconciliation.');
 }
 if(registry.launches.length)await recheckFinalizedAccountReconciliationContext({connection,context,coverageStartSlot:Math.min(...registry.launches.map(row=>row.coverageStartSlot))});
 const artifact={schemaVersion:1,cluster:'devnet',scope:FINANCIAL_RECONCILIATION_SCOPE,registryHash:registry.registryHash,
  checkedAt:new Date(now()).toISOString(),programs,launchProofs:Object.fromEntries(launchProofs),accounts};
 const witness={...artifact,accounts:accounts.map(({transactions,...row})=>({...row,transactionCount:transactions?.length??null}))};
 return{artifact,witness};
}
