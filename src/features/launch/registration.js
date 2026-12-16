import {verifiedPilotLaunchRegistration} from '../../../pilot-event-signals.js';
import {finishRewardVaultSetup} from './reward-vault-handoff.js';

// Register the existing mint only. This phase never builds or sends a coin transaction.
export async function finishLaunchRegistration(app, {policy,session,journalId,
  storage=globalThis.localStorage,onStatus=message=>app.setLaunchStatus(message)}={}) {
  const busy=pending=>globalThis.dispatchEvent?.(new CustomEvent('funded:launch-registration-state',{detail:{id:journalId,pending}}));
  busy(true);
  try{
  app.assertWalletSessionCurrent(session);
  const atomic=policy.policyAuthorization?.kind==='atomic-launch-v1';
  if(policy.policyAuthorization&&!atomic)throw Error('Saved launch authorization version is unsupported. Verify its existing transaction before registration.');
  if(atomic&&(!policy.signature||policy.policyAuthorization.version!==1
    ||!(/^[a-f0-9]{64}$/).test(policy.policyAuthorization.intentHash)
    ||!(/^[a-f0-9]{64}$/).test(policy.policyAuthorization.metadataStatementHash)))throw Error('Saved atomic launch authorization is incomplete. Verify its existing transaction before registration.');
  const {mint,signature,creatorWallet}=policy,key=`funded.launch.${mint}`;
  const changed=()=>Error('The saved launch changed during registration. Keep the original receipt for recovery.');
  let draft=storage.getItem(key);
  const assertOriginal=()=>{
    app.assertWalletSessionCurrent(session);
    if(!mint||!signature||!creatorWallet||policy.cluster!=='devnet'||session.address!==creatorWallet
      ||policy.mint!==mint||policy.creatorWallet!==creatorWallet||policy.signature!==signature||policy.pumpFeeRoute?.transaction!==signature
      ||!draft||storage.getItem(key)!==draft)throw changed();
  };
  assertOriginal();
  const saved=JSON.parse(draft);
  if(saved?.mint!==mint||saved.creatorWallet!==creatorWallet||saved.cluster!=='devnet'
    ||(saved.signature&&saved.signature!==signature)||(saved.pumpFeeRoute?.transaction&&saved.pumpFeeRoute.transaction!==signature))throw changed();
  if(!atomic&&!policy.policySignature){
    if(typeof session.provider.signMessage!=='function')throw Error('Wallet message signing is required to register the launch policy.');
    onStatus('Coin confirmed. Approve its launch policy to finish registration. This message does not send SOL.');
    const statement=await app.launchPolicyStatement(policy);
    assertOriginal();
    const signed=await session.provider.signMessage(new TextEncoder().encode(statement));
    assertOriginal();
    policy.policySignature=app.bs58.encode(signed.signature||signed);
    draft=JSON.stringify(policy);storage.setItem(key,draft);
  }
  assertOriginal();
  let registration=policy;
  if(Object.hasOwn(policy,'rewardVaultSetup')){
    const previous=policy.rewardVaultSetup;
    await finishRewardVaultSetup(app,{policy,session,storage,onStatus,assertDraft:assertOriginal});
    if(policy.rewardVaultSetup!==previous)draft=JSON.stringify(policy);
    assertOriginal();
    registration={...policy};
    delete registration.rewardVaultSetup;
  }
  onStatus('Finishing launch registration… Keep this page open.');
  const response=await app.apiRequest('/api/launches',{method:'POST',body:registration});
  assertOriginal();
  if(!verifiedPilotLaunchRegistration(response,mint)||response.data.creatorWallet!==creatorWallet
    ||response.data.signature!==signature||response.data.pumpFeeRoute?.transaction!==signature)
    throw Error('Launch registration could not be verified. Retry registration for this existing coin.');
  app.recordLaunchEvent(journalId,{state:'completed',mint,signature});
  if(storage.getItem(key)===draft)storage.removeItem(key);
  return response;
  }finally{busy(false);}
}
