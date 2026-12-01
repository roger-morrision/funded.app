import {finishLaunchRegistration} from '../../features/launch/registration.js';
import {showLaunchSuccess} from '../../features/launch/success-dialog.js';

export function initializeLaunchRegistrationRecovery(appState) {
  let recovering=false;
  window.addEventListener('funded:recover-registration', async event => {
    const {mint,id}=event.detail||{};
    const report = (message,pending=true) => window.dispatchEvent(new CustomEvent('funded:recovery-result', { detail:{id,message,pending} }));
    if(recovering||appState.launchSubmitting){report('Launch completion is already in progress. Finish the current wallet request.',false);return;}
    recovering=true;
    const completed=(row,signature)=>{
      report('Launch complete. The original coin is verified and registered. No new coin transaction was sent.',false);
      appState.setLaunchLinks('Launch complete ✓\nYour original coin is verified and registered.',[
        {label:'Open token page →',href:`/token/${encodeURIComponent(mint)}`},
      ]);
      showLaunchSuccess({mint,name:row.name,symbol:row.symbol,signature,registered:true});
      void appState.loadVerifiedLaunchPolicies().catch(()=>{});
    };
    try {
      const row = appState.readLaunchJournal().find(item => item.id === id && item.mint === mint
        && ['submitted', 'confirmed', 'unknown', 'verification-pending', 'registration-pending'].includes(item.state));
      if (!row || row.cluster !== 'devnet') throw new Error('No pending Solana registration matches this request.');
      const launchSignature = row.events?.filter(item => item.step === 'launch' && item.signature).at(-1)?.signature
        || (['verification-pending', 'registration-pending'].includes(row.state) ? row.signature : null);
      if (!launchSignature) throw new Error('The original Pump launch signature is missing. Check the saved receipts; no transaction will be sent.');
      const policy = JSON.parse(localStorage.getItem(`funded.launch.${mint}`) || 'null');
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
      if (listed.available && Array.isArray(listed.data) && listed.data.some(item => item.onchainVerified === true
        && appState.policyMatchesJournal(item, { ...row, signature:launchSignature }))) {
        appState.recordLaunchEvent(id, { state:'completed', mint, signature:launchSignature });
        localStorage.removeItem(`funded.launch.${mint}`);
        completed(row,launchSignature);
        return;
      }
      const result = await finishLaunchRegistration(appState,{policy,session,journalId:id,onStatus:report});
      if (appState.verifiedPilotLaunchRegistration(result, mint)) appState.emitPilotSignal('launch-confirmed');
      completed(row,launchSignature);
    } catch (error) { report(error.message,false); }
    finally{recovering=false;}
  });
}
