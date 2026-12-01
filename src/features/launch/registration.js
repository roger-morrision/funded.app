import {verifiedPilotLaunchRegistration} from '../../../pilot-event-signals.js';

// Register the existing mint only. This phase never builds or sends a coin transaction.
export async function finishLaunchRegistration(app, {policy,session,journalId,
  storage=globalThis.localStorage,onStatus=message=>app.setLaunchStatus(message)}={}) {
  const busy=pending=>globalThis.dispatchEvent?.(new CustomEvent('funded:launch-registration-state',{detail:{id:journalId,pending}}));
  busy(true);
  try{
  app.assertWalletSessionCurrent(session);
  if(!policy.policySignature){
    if(typeof session.provider.signMessage!=='function')throw Error('Wallet message signing is required to register the launch policy.');
    onStatus('Coin confirmed. Approve its launch policy to finish registration. This message does not send SOL.');
    const statement=await app.launchPolicyStatement(policy);
    app.assertWalletSessionCurrent(session);
    const signed=await session.provider.signMessage(new TextEncoder().encode(statement));
    app.assertWalletSessionCurrent(session);
    policy.policySignature=app.bs58.encode(signed.signature||signed);
    storage.setItem(`funded.launch.${policy.mint}`,JSON.stringify(policy));
  }
  app.assertWalletSessionCurrent(session);
  onStatus('Finishing launch registration… Keep this page open.');
  const response=await app.apiRequest('/api/launches',{method:'POST',body:policy});
  if(!verifiedPilotLaunchRegistration(response,policy.mint))throw Error('Launch registration could not be verified. Retry registration for this existing coin.');
  app.recordLaunchEvent(journalId,{state:'completed',mint:policy.mint,signature:policy.signature});
  storage.removeItem(`funded.launch.${policy.mint}`);
  return response;
  }finally{busy(false);}
}
