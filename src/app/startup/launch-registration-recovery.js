import {finishLaunchRegistration} from '../../features/launch/registration.js';
import {requireRewardVaultRecovery} from '../../features/launch/reward-vault-handoff.js';
import {showLaunchSuccess} from '../../features/launch/success-dialog.js';
import {custodyLaunchNeedsRecovery} from '../../../launch-journal.js';

export function initializeLaunchRegistrationRecovery(appState) {
  let recovering=false;
  window.addEventListener('funded:recover-registration', async event => {
    const {mint,id}=event.detail||{};
    const report = (message,pending=true) => window.dispatchEvent(new CustomEvent('funded:recovery-result', { detail:{id,message,pending} }));
    if(recovering||appState.launchSubmitting){report('Launch completion is already in progress. Finish the current wallet request.',false);return;}
    recovering=true;
    const completed=(row,signature)=>{
      report('Launch complete. The original coin is verified and registered.',false);
      appState.setLaunchLinks('Launch complete ✓\nYour original coin is verified and registered.',[
        {label:'Open token page →',href:`/token/${encodeURIComponent(mint)}`},
      ]);
      showLaunchSuccess({mint,name:row.name,symbol:row.symbol,signature,registered:true});
      void appState.loadVerifiedLaunchPolicies().catch(()=>{});
    };
    try {
      const row = appState.readLaunchJournal().find(item => item.id === id && item.mint === mint
        && (custodyLaunchNeedsRecovery(item)||['submitted', 'confirmed', 'unknown', 'verification-pending', 'registration-pending'].includes(item.state)));
      if (!row || row.cluster !== 'devnet') throw new Error('No pending Solana registration matches this request.');
      if(row.step==='custody-standard'||row.events?.some(item=>item.step==='custody-standard')){
        const session=appState.captureWalletSession();
        if(!session||session.address!==row.payer)throw Error('Connect the original launch wallet before recovery.');
        const {resumeCustodyStandardLaunch}=await import('../../features/launch/custody-standard.js');
        const config=await appState.apiRequest('/api/v3-launch-config');appState.assertWalletSessionCurrent(session);
        const result=await resumeCustodyStandardLaunch(appState,{mint,session,config:config.available?config.data:null,onStatus:report});
        if(result.expiredUnsigned===true){report('The unsigned request expired and no coin was created. Refresh the estimate before starting a new launch.',false);return;}
        if(result.cancelledUnprepared===true){report('The unused launch preparation was cancelled. Refresh the estimate before starting a new launch.',false);return;}
        appState.emitPilotSignal('launch-confirmed');completed(row,result.policy.signature);return;
      }
      const launchSignature = row.events?.filter(item => item.step === 'launch' && item.signature).at(-1)?.signature
        || (['verification-pending', 'registration-pending'].includes(row.state) ? row.signature : null);
      if (!launchSignature) throw new Error('The original Pump launch signature is missing. Check the saved receipts; no transaction will be sent.');
      const key=`funded.launch.${mint}`,draft=localStorage.getItem(key);
      const policy = JSON.parse(draft || 'null');
      if (!policy || policy.mint !== mint || policy.creatorWallet !== row.payer || policy.cluster !== 'devnet')
        throw new Error('Saved registration details are unavailable. Check the confirmed mint and receipt; do not recreate the coin.');
      if (!policy.signature) { policy.signature = launchSignature; policy.pumpFeeRoute.transaction = launchSignature; }
      if(policy.policyAuthorization?.kind==='atomic-launch-v1'&&policy.creatorLaunchBurn){
        policy.creatorLaunchBurn.receipt={...policy.creatorLaunchBurn.receipt,signature:launchSignature,atomicWithPumpLaunch:true};
      }
      if (!appState.policyMatchesJournal(policy, { ...row, signature:launchSignature }))
        throw new Error('Saved policy does not match this launch. Do not recreate the coin.');
      const session = appState.captureWalletSession();
      if (!session || session.address !== row.payer) throw new Error('Connect the original launch wallet before registration.');
      appState.assertWalletSessionCurrent(session);
      const listed = await appState.apiRequest('/api/launches');
      const assertOriginal=()=>{
        appState.assertWalletSessionCurrent(session);
        if(session.address!==row.payer||localStorage.getItem(key)!==draft)throw Error('The launch wallet or saved receipt changed during recovery.');
      };
      assertOriginal();
      if (listed.available && Array.isArray(listed.data) && listed.data.some(item => item.onchainVerified === true
        && item.signature===launchSignature && item.pumpFeeRoute?.transaction===launchSignature
        && appState.policyMatchesJournal(item, { ...row, signature:launchSignature }))) {
        appState.recordLaunchEvent(id, { state:'completed', mint, signature:launchSignature });
        if(localStorage.getItem(key)===draft)localStorage.removeItem(key);
        completed(row,launchSignature);
        return;
      }
      if(Object.hasOwn(policy,'rewardVaultSetup')||policy.pumpFeeRoute?.scope==='per-mint-v3'){
        const config=await appState.apiRequest('/api/v3-launch-config');
        assertOriginal();
        if(!config.available||!config.data)throw Error('Launch configuration is unavailable. Keep the original receipt for recovery.');
        if(Object.hasOwn(policy,'rewardVaultSetup')||config.data.generationAdmission)requireRewardVaultRecovery(policy,config.data);
      }
      const result = await finishLaunchRegistration(appState,{policy,session,journalId:id,onStatus:report});
      if (appState.verifiedPilotLaunchRegistration(result, mint)) appState.emitPilotSignal('launch-confirmed');
      completed(row,launchSignature);
    } catch (error) { report(error.message,false); }
    finally{recovering=false;}
  });
}
