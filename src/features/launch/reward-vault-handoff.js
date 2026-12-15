import {SOLANA_GENESIS} from '../../../solana-network.js';

const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const pending=()=>Error('Reward vault verification is pending. Retry registration for this existing coin with the original wallet.');

export function requireRewardVaultRecovery(policy,config){
 const saved=policy.rewardVaultSetup,current=config?.generationAdmission;
 const hasIdentifiers=['preparationId','messageHash','intentHash','recoveryOnly'].some(k=>Object.hasOwn(saved||{},k));
 if(policy.cluster!=='devnet'||config?.cluster!=='devnet'||!current||!saved
   ||current.version!==1||current.cluster!=='devnet'||current.generationId!==saved.generationId
   ||current.generationIdentityDigest!==saved.generationIdentityDigest||current.baselineSlot!==saved.baselineSlot
   ||config.programId!==policy.pumpFeeRoute?.programId||config.initialAuthority!==policy.pumpFeeRoute?.initialAuthority
   ||(hasIdentifiers&&(!hex(saved.preparationId)||!hex(saved.messageHash)||!hex(saved.intentHash))))
  throw Error('The original reward vault preparation could not be matched to this Devnet launch. Keep the existing coin and receipt for recovery.');
}

// A browser receipt only determines when registration can be requested.
// Native setup eligibility, signing, submission and publication remain private.
export async function finishRewardVaultSetup(app,{policy,session,storage,onStatus,assertDraft}){
 const {mint,creatorWallet,signature,pumpFeeRoute}=policy,setup=policy.rewardVaultSetup;
 const key='funded.launch.'+mint;
 if(policy.chain!=='solana'||policy.cluster!=='devnet'||session.address!==creatorWallet||!signature
  ||setup?.version!==1||setup.cluster!=='devnet'||typeof setup.generationId!=='string'||!setup.generationId
  ||!hex(setup.generationIdentityDigest)||!Number.isSafeInteger(setup.baselineSlot)||setup.baselineSlot<1
  ||!pumpFeeRoute?.initialAuthority)throw pending();
 const current=()=>{
  app.assertWalletSessionCurrent(session);
  if(session.address!==creatorWallet||policy.mint!==mint||policy.signature!==signature||policy.creatorWallet!==creatorWallet)throw pending();
 };
 const call=async(action,body)=>{
  current();
  const response=await app.apiRequest('/api/custody/reward-vault/'+action,{method:'POST',body,credentials:'same-origin',redirect:'error'});
  current();
  if(!response?.available||response.data?.schemaVersion!==1||response.data.financialAdmission!==false)throw pending();
  return response.data;
 };
 let execute=false;
 if(!Object.hasOwn(setup,'preparationId')){
  onStatus('Checking the reward vault for this coin…');
  const prepared=await call('prepare',{mint});
  const recoveryOnly=prepared.status==='recovery-only'&&prepared.originalOnly===true;
  if(prepared.kind!=='reward-vault'||prepared.phase!=='vault'||!hex(prepared.preparationId)
    ||!hex(prepared.messageHash)||!hex(prepared.intentHash)||prepared.intentId!=='reward:vault:'+prepared.intentHash
    ||!Array.isArray(prepared.walletSigners)||prepared.walletSigners.length!==0
    ||(recoveryOnly?prepared.unsignedTransactionBase64!==undefined:
     prepared.status!==undefined||prepared.originalOnly!==undefined||typeof prepared.unsignedTransactionBase64!=='string'||!prepared.unsignedTransactionBase64))throw pending();
  assertDraft?.();
  const draft=JSON.parse(storage.getItem(key)||'null');
  if(draft?.mint!==mint||draft.creatorWallet!==creatorWallet||draft.signature!==signature
    ||draft.rewardVaultSetup?.generationIdentityDigest!==setup.generationIdentityDigest||draft.rewardVaultSetup.preparationId!==undefined)throw pending();
  // Save identifiers before the first attempt. Any retry must inspect this ID first.
  const saved={...setup,preparationId:prepared.preparationId,messageHash:prepared.messageHash,intentHash:prepared.intentHash,recoveryOnly};
  const serialized=JSON.stringify({...policy,rewardVaultSetup:saved});
  storage.setItem(key,serialized);
  if(storage.getItem(key)!==serialized)throw pending();
  policy.rewardVaultSetup=saved;
  execute=!recoveryOnly;
 }
 const {intentHash}=policy.rewardVaultSetup;
 let {preparationId,messageHash}=policy.rewardVaultSetup;
 if(!hex(preparationId)||!hex(messageHash)||!hex(intentHash))throw pending();
 onStatus('Verifying the original reward vault receipt…');
 let result;
 if(!execute){
  const original=storage.getItem(key);
  result=await call('recover',{mint,preparationId});
  if(result.status==='unsigned-successor'){
   const keys='financialAdmission|generationId|generationIdentityDigest|intentHash|messageHash|mint|preparationId|previousMessageHash|previousPreparationId|schemaVersion|status';
   // The private successor proof replaces an expired, never-reserved preview;
   // the old ticket's recovery-only flag still cannot authorize its execution.
   if(Object.keys(result).sort().join('|')!==keys
     ||result.mint!==mint||result.generationId!==setup.generationId||result.generationIdentityDigest!==setup.generationIdentityDigest
     ||result.intentHash!==intentHash||result.previousPreparationId!==preparationId||result.previousMessageHash!==messageHash
     ||!hex(result.preparationId)||result.preparationId===preparationId||!hex(result.messageHash)||result.messageHash===messageHash)throw pending();
   assertDraft?.();
   const draft=JSON.parse(original||'null'),prior=draft?.rewardVaultSetup;
   if(draft?.mint!==mint||draft.creatorWallet!==creatorWallet||draft.signature!==signature
     ||prior?.generationId!==setup.generationId||prior.generationIdentityDigest!==setup.generationIdentityDigest
     ||prior.baselineSlot!==setup.baselineSlot||prior.preparationId!==preparationId||prior.messageHash!==messageHash
     ||prior.intentHash!==intentHash||storage.getItem(key)!==original)throw pending();
   const saved={...setup,preparationId:result.preparationId,messageHash:result.messageHash,intentHash,recoveryOnly:false};
   const serialized=JSON.stringify({...policy,rewardVaultSetup:saved});
   storage.setItem(key,serialized);
   if(storage.getItem(key)!==serialized)throw pending();
   policy.rewardVaultSetup=saved;
   ({preparationId,messageHash}=saved);
   execute=true;
  }else{
   // This exact private journal projection requires an unreserved original.
   execute=policy.rewardVaultSetup.recoveryOnly!==true&&result.status==='prepared'&&result.originalOnly===true
    &&result.preparationId===preparationId&&result.messageHash===messageHash&&hex(result.reservationId)
    &&Object.keys(result).sort().join('|')==='financialAdmission|messageHash|originalOnly|preparationId|reservationId|schemaVersion|status';
  }
 }
 const input={mint,preparationId};
 if(execute)result=await call('execute',input);
 if(execute&&result.terminalOutcome==null)result=await call('recover',input);
 if(result.version!==1||result.family!=='reward'||result.phase!=='vault'||result.intentId!=='reward:vault:'+intentHash
   ||result.intentHash!==intentHash||result.messageHash!==messageHash||result.generationId!==setup.generationId
   ||result.genesisHash!==SOLANA_GENESIS.devnet||result.authority!==pumpFeeRoute.initialAuthority
   ||!hex(result.reservationId)||!hex(result.wireHash)||result.originalArchived!==true||result.terminalOutcome!=='succeeded'
   ||!Number.isSafeInteger(result.terminalSlot)||result.terminalSlot<=setup.baselineSlot
   ||typeof result.signature!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(result.signature))throw pending();
}
