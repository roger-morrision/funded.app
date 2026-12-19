// The current step of a running claim, so claim buttons say what is happening
// ("Approve in wallet…") instead of a bare "Claiming…". Display only: stages are
// reported by the shared wallet sign-in, prepare, approval and verification code,
// and only a button that is busy with a claim shows them.
export const CLAIM_STAGE_LABELS = Object.freeze({
  signin:'Sign in with wallet…',
  preparing:'Preparing claim…',
  'awaiting-wallet':'Approve in wallet…',
  'wallet-signed':'Sending payment…',
  verifying:'Confirming payment…',
});
const events = new EventTarget();
let current = null;

export function reportClaimStage(stage) {
  if (!Object.hasOwn(CLAIM_STAGE_LABELS, stage) || stage === current) return;
  current = stage;
  events.dispatchEvent(new Event('stage'));
}
export const currentClaimStage = () => current;
export const claimStageLabel = (stage = current) => CLAIM_STAGE_LABELS[stage] || 'Claiming…';
export function onClaimStage(listener) {
  const handler = () => listener(current);
  events.addEventListener('stage', handler);
  return () => events.removeEventListener('stage', handler);
}

// Options for a claim flow that report its stages: the free wallet sign-in (only when one
// will be asked for), wallet approval and the signed payment being sent.
export function claimStageReporting(appState, { interactive = false, onSigned = null } = {}) {
  return {
    ensureSession:async session => {
      if (interactive && !appState.walletSignIn.ready?.(session)) reportClaimStage('signin');
      try { return await appState.walletSignIn.ensure(session, interactive ? { interactive:true } : undefined); }
      finally { if (current === 'signin') reportClaimStage('preparing'); }
    },
    signer:{ onApprovalRequested:() => reportClaimStage('awaiting-wallet'),
      onSigned:(...args) => { reportClaimStage('wallet-signed'); onSigned?.(...args); } },
  };
}

// Starts a claim on `button`: its text follows each stage until the returned stop() runs.
// `format` can add context, such as "(1 of 2)".
export function trackClaimStage(button, { format = label => label } = {}) {
  current = 'preparing';
  const show = () => { if (button?.isConnected !== false) button.textContent = format(claimStageLabel()); };
  show();
  const off = onClaimStage(show);
  return () => { off(); current = null; };
}
