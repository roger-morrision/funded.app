import { APP_NET } from '../shared/app-network.js';
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import qrcode from 'qrcode-generator';
import {prepareCombinedWalletSignIn,redeemPhantomConnectSignIn} from '../../../wallet-combined-signin.js';

const MOBILE_WALLET_SESSION_KEY = 'funded.app.phantom.mobile.session';
const walletQrImage = link => { const code=qrcode(0,'M');code.addData(link);code.make();return code.createDataURL(4,16); };

// Owns only the mobile relay and QR lifecycle. The app owns the active wallet.
export function createMobileWalletController({
  apiRequest, getSolana, getWallet, activateWallet, allowWalletReconnect, completeCombinedSignIn, getWalletSignInReferralContext = () => null, acceptWalletReferralState = () => {},
  wasWalletManuallyDisconnected, closeDialog, showToast,
  window = globalThis.window, document = globalThis.document,
  sessionStorage, navigator = globalThis.navigator,
}) {
  // Access can throw in privacy-restricted browsers. Resolve it only inside
  // the guarded mobile operations, so ordinary navigation can still start.
  const storage = () => sessionStorage ?? globalThis.sessionStorage;
  let mobileWalletRequestVersion = 0;
  let mobileWalletLink = '';

  function mobileWalletHex(bytes){ return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join(''); }
  async function registerMobileWalletFlow(signRequest = null, transactionRequest = null){
    const id = mobileWalletHex(24), pollToken = mobileWalletHex(32);
    const result = await apiRequest('/api/mobile-wallet/relay', { method:'POST', body:{ id, pollToken, ...(signRequest ? { signRequest } : {}), ...(transactionRequest ? { transactionRequest } : {}) } });
    if (!result.available) throw new Error('Wallet connection API is unavailable in this browser build.');
    if (!result.data?.callbackUrl || new URL(result.data.callbackUrl).origin !== window.location.origin) throw new Error('Wallet callback is unavailable on this app origin.');
    return { id, pollToken, callbackUrl:result.data.callbackUrl, expiresAt:Date.now() + 5 * 60_000 };
  }
  function showMobileWalletRequest(link, phase, qrLink = link){
    const dialog = document.querySelector('#mobile-wallet-dialog');
    const message = document.querySelector('#mobile-wallet-message');
    const qr = document.querySelector('#mobile-wallet-qr');
    const qrLabel = document.querySelector('#mobile-wallet-qr-label');
    const alternate = document.querySelector('#mobile-wallet-alternate');
    if (alternate) alternate.hidden = phase !== 'sign';
    if (phase === 'sign-handoff') {
      dialog.querySelector('h2').textContent = 'Sign in on your phone';
      const steps = dialog.querySelectorAll('.mobile-wallet-steps span');
      if (steps.length === 3) { steps[0].textContent = 'Phantom opens the sign-in on your phone (or tap Continue there)'; steps[1].textContent = 'Tap Connect and sign the message'; steps[2].textContent = 'Return to this desktop'; }
      mobileWalletLink = link;
      message.textContent = 'No need to scan again: your phone continues from the connection you just approved. If nothing opens there, scan this QR instead.';
      qr.src = walletQrImage(qrLink);
      qr.alt = 'Scan to open richpad.fun signer in Phantom'; qr.hidden = false;
      qrLabel.textContent = 'Waiting for the signature from Phantom · expires in 5 minutes';
      if (!dialog.open) { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', ''); }
      return;
    }
    dialog.querySelector('h2').textContent = phase === 'connect' ? 'Connect Phantom to this desktop' : phase === 'sign-fallback' ? 'Approve the message in Phantom' : phase === 'claim-transaction' ? 'Review the claim in Phantom' : phase === 'transaction' ? 'Review the Solana trade in Phantom' : 'Approve the claim in Phantom';
    const steps = dialog.querySelectorAll('.mobile-wallet-steps span');
    if (steps.length === 3) {
      steps[0].textContent = 'Scan this QR with Phantom on your phone';
      steps[1].textContent = phase === 'connect' ? 'Approve once in Phantom' : phase === 'sign-fallback' ? 'Tap Connect and sign the message' : phase === 'transaction' ? 'Tap Connect and review, then approve the transaction' : 'Approve the claim message in Phantom';
      steps[2].textContent = phase === 'connect' ? 'Return to this desktop' : phase === 'transaction' ? 'Return here for Solana confirmation' : 'Return to this desktop for payout verification';
    }
    mobileWalletLink = link;
    message.textContent = phase === 'connect' ? 'Scan with Phantom and approve this Solana wallet connection. The address will appear in this desktop tab.' : phase === 'sign-fallback' ? 'Scan with Phantom, then tap Connect and sign on the richpad.fun signer page. The signature returns to this desktop tab.' : phase === 'transaction' ? 'This QR opens a small richpad.fun signer inside Phantom. Review the amount, fee, and token there before approving. Your desktop wallet stays connected and submits the signed transaction.' : 'Scan with Phantom and approve the claim message. The signature will return to this desktop tab.';
    qr.src = walletQrImage(qrLink);
    qr.alt = phase === 'connect' ? 'Scan to connect Phantom mobile wallet to this desktop' : phase === 'sign-fallback' ? 'Scan to open richpad.fun signer in Phantom' : phase === 'transaction' ? 'Scan to sign the Solana trade transaction with Phantom mobile wallet' : 'Scan to sign claim message with Phantom mobile wallet';
    qr.hidden = false;
    qrLabel.textContent = 'Waiting for approval in Phantom · expires in 5 minutes';
    if(phase==='claim-transaction'){
      if(steps.length===3)steps[1].textContent='Review the claim transaction and network fee, then approve';
      message.textContent='Review this claim inside Phantom. Your wallet pays the network fee. Return to this desktop for payout verification.';
      qr.alt='Scan to review the claim transaction in Phantom';
    }
    if (!dialog.open) { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', ''); }
  }
  async function waitForMobileWalletFlow(flow, version){
    let temporaryFailures = 0;
    while (Date.now() < flow.expiresAt) {
      if (version !== mobileWalletRequestVersion || !document.querySelector('#mobile-wallet-dialog')?.open) throw new Error('Wallet request cancelled on desktop.');
      let response;
      try {
        response = await apiRequest(`/api/mobile-wallet/relay/${flow.id}`, { headers:{ 'x-mobile-wallet-token':flow.pollToken }, cache:'no-store' });
        temporaryFailures = 0;
      } catch (error) {
        if (/API request failed \((?:502|503|504)\)|Failed to fetch|API service unavailable/i.test(String(error.message))) {
          if (++temporaryFailures <= 5) { await new Promise(resolve => setTimeout(resolve, 1200)); continue; }
          throw new Error('Connection interrupted. Close this QR and start the wallet request again.');
        }
        if (/API request failed \(404\)/.test(String(error.message))) throw new Error('Wallet request expired. Close this QR and start the wallet request again.');
        throw error;
      }
      // Closing or replacing the QR while the poll is in flight invalidates its result.
      if (version !== mobileWalletRequestVersion || !document.querySelector('#mobile-wallet-dialog')?.open) throw new Error('Wallet request cancelled on desktop.');
      if (response.data?.status === 'complete') return response.data.result;
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
    throw new Error('Phantom approval expired. Start a new wallet request.');
  }
  async function createMobileWalletProvider(session, { handoff = null } = {}){
    const { verifyPhantomMobileSession, verifyPhantomMobileSignature, verifyPhantomMobileTransaction } = await import('../../../phantom-mobile-crypto.js');
    verifyPhantomMobileSession(session, window.location.origin);
    const { PublicKey } = await getSolana();
    let pendingTradeFlow = null;
    const provider = {
      publicKey:new PublicKey(session.publicKey), isConnected:true, remoteMobile:true,
      async signTransaction(transaction){
        if (!provider.isConnected) throw new Error('Reconnect the mobile wallet before trading.');
        const transactionRequest = { publicKey:session.publicKey, transaction:Buffer.from('message' in transaction ? transaction.serialize() : transaction.serialize({ requireAllSignatures:false, verifySignatures:false })).toString('base64'), ...(Number.isSafeInteger(transaction.fundedLastValidBlockHeight) ? { lastValidBlockHeight:transaction.fundedLastValidBlockHeight } : {}), ...(transaction.fundedTradeSummary ? { summary:transaction.fundedTradeSummary } : {}), ...(transaction.fundedLaunchSummary ? { summary:transaction.fundedLaunchSummary } : {}) };
        if(transaction.fundedClaimSummary)transactionRequest.summary=transaction.fundedClaimSummary;
        if(transaction.fundedLaunchSigning!==undefined){
          transactionRequest.launchSigning={localSignerPublicKeys:[...transaction.fundedLaunchSigning.localSignerPublicKeys]};
        }
        const flow = await registerMobileWalletFlow(null, transactionRequest);
        pendingTradeFlow = flow;
        const version = ++mobileWalletRequestVersion;
        const signerUrl = `${window.location.origin}/api/mobile-wallet/trade/${flow.id}`;
        const browseLink = `https://phantom.app/ul/browse/${encodeURIComponent(signerUrl)}?ref=${encodeURIComponent(window.location.origin)}`;
        showMobileWalletRequest(browseLink, transactionRequest.summary?.kind==='claim'?'claim-transaction':'transaction');
        try {
          const result = await waitForMobileWalletFlow(flow, version);
          if (!Number.isSafeInteger(result.lastValidBlockHeight) || result.lastValidBlockHeight <= 0) throw new Error('Phantom returned a trade without a verified Solana expiry. Nothing was submitted.');
          if(transactionRequest.launchSigning && result.lastValidBlockHeight!==transactionRequest.lastValidBlockHeight)
            throw new Error('Phantom changed the reviewed launch expiry. Nothing was submitted.');
          const signed = verifyPhantomMobileTransaction(transaction, result.transaction, session.publicKey, result.blockhash, transactionRequest.launchSigning||null);
          signed.fundedLastValidBlockHeight = result.lastValidBlockHeight;
          closeDialog('mobile-wallet-dialog');
          return signed;
        } catch (error) {
          const label = document.querySelector('#mobile-wallet-qr-label');
          if (label) label.textContent = error.message;
          throw error;
        }
      },
      async reportTradeSubmission(signature){
        if (!pendingTradeFlow) return;
        const flow = pendingTradeFlow;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const response = await fetch(`/api/mobile-wallet/trade-status/${flow.id}`, { method:'POST', headers:{ 'content-type':'application/json', 'x-mobile-wallet-token':flow.pollToken }, body:JSON.stringify({ signature }) });
            if (response.ok) return;
          } catch { /* Retry a transient relay failure. */ }
          if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw new Error('Could not update the phone with the Solana transaction signature.');
      },
      async signMessage(message){
        if (!provider.isConnected) throw new Error('Reconnect the mobile wallet before signing.');
        const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
        const statement = new TextDecoder('utf-8', { fatal:true }).decode(bytes);
        const flow = await registerMobileWalletFlow({ message:statement, publicKey:session.publicKey });
        const version = ++mobileWalletRequestVersion;
        const signerUrl = `${window.location.origin}/api/mobile-wallet/sign/${flow.id}`;
        const browseLink = `https://phantom.app/ul/browse/${encodeURIComponent(signerUrl)}?ref=${encodeURIComponent(window.location.origin)}`;
        // First signature right after connecting: the phone page from the connect
        // approval opens it, so no second scan. The QR stays as a fallback.
        const connectFlow = handoff && Date.now() < handoff.expiresAt ? handoff : null; handoff = null;
        const handedOff = connectFlow ? await apiRequest(`/api/mobile-wallet/next/${connectFlow.id}`, { method:'POST', headers:{ 'x-mobile-wallet-token':connectFlow.pollToken }, body:{ next:flow.id } }).then(() => true, () => false) : false;
        showMobileWalletRequest(browseLink, handedOff ? 'sign-handoff' : 'sign-fallback');
        try {
          const signed = await waitForMobileWalletFlow(flow, version);
          const signature = verifyPhantomMobileSignature(bytes, signed.signature, session.publicKey);
          closeDialog('mobile-wallet-dialog');
          return { signature };
        } catch (error) { document.querySelector('#mobile-wallet-qr-label').textContent = error.message; throw error; }
      },
      async disconnect(){ provider.isConnected = false; storage().removeItem(MOBILE_WALLET_SESSION_KEY); },
    };
    return provider;
  }
  async function openMobileWalletDialog({ interactiveSignIn = true } = {}){
    if (window.location.protocol !== 'https:') { showToast('Use the hosted HTTPS site to connect Phantom on your phone.'); return; }
    const version = ++mobileWalletRequestVersion;
    let savedSession = null, activated = false;
    const assertCurrent = (shown = true) => {
      if (version !== mobileWalletRequestVersion || (shown && !document.querySelector('#mobile-wallet-dialog')?.open)) throw new Error('Wallet request cancelled on desktop.');
    };
    try {
      const [{ default: nacl }, { decryptPhantomMobileResult, verifyPhantomMobileSession }] = await Promise.all([import('tweetnacl'), import('../../../phantom-mobile-crypto.js')]);
      const challenge = interactiveSignIn && typeof completeCombinedSignIn === 'function'
        ? await prepareCombinedWalletSignIn(apiRequest, 'phantom-connect', window.location.origin, APP_NET, getWalletSignInReferralContext(null)) : null;
      assertCurrent(false);
      const flow = await registerMobileWalletFlow();
      assertCurrent(false);
      const keyPair = nacl.box.keyPair();
      const link = new URL('https://phantom.app/ul/v1/connect');
      link.search = new URLSearchParams({ app_url:challenge?.appUrl || window.location.origin, dapp_encryption_public_key:bs58.encode(keyPair.publicKey), redirect_link:flow.callbackUrl, cluster:APP_NET }).toString();
      showMobileWalletRequest(link.toString(), 'connect');
      if(challenge){
        document.querySelector('#mobile-wallet-dialog').querySelector('h2').textContent='Connect & sign in with Phantom';
        document.querySelector('#mobile-wallet-message').textContent='Approve the wallet connection. When available, the same approval signs you in. No transaction or network fee.';
      }
      const result = await waitForMobileWalletFlow(flow, version);
      if (result.errorCode) throw new Error(result.errorMessage || 'Phantom connection was cancelled.');
      if (!result.phantom_encryption_public_key || bs58.decode(result.phantom_encryption_public_key).length !== 32) throw new Error('Phantom did not return an encryption key.');
      const sharedSecret = nacl.box.before(bs58.decode(result.phantom_encryption_public_key), keyPair.secretKey);
      const approved = decryptPhantomMobileResult(result, sharedSecret);
      const session = verifyPhantomMobileSession({ publicKey:approved.public_key, session:approved.session, secretKey:bs58.encode(keyPair.secretKey), phantomPublicKey:result.phantom_encryption_public_key }, window.location.origin);
      const provider = await createMobileWalletProvider(session, { handoff:flow });
      assertCurrent();
      savedSession=JSON.stringify(session);
      storage().setItem(MOBILE_WALLET_SESSION_KEY, savedSession);
      let signedIn = null, signInNote = '';
      if (challenge) {
        try {
          signedIn = await redeemPhantomConnectSignIn({session,challenge,complete:completeCombinedSignIn,
            assertCurrent:() => assertCurrent(),origin:window.location.origin,cluster:APP_NET});
        } catch (error) {
          // A reused or clock-skewed Phantom session cannot prove a fresh sign-in. The wallet still
          // connects; ownership is proven separately when a protected action needs it. No session is granted.
          if (!/^Invalid Phantom session timestamp/.test(String(error?.message))) throw error;
          console.warn(error.message);
          signInNote = ` (${error.message})`;
        }
      }
      assertCurrent();
      if(signedIn?.walletReferral)acceptWalletReferralState(signedIn,session.publicKey);
      allowWalletReconnect();
      // When the combined sign-in could not complete, ask for the sign-in message now, at connect time (it continues
// on the phone from this connection), instead of surprising the user after their first protected action.
      activateWallet(provider, 'Phantom mobile wallet connected', { interactiveSignIn:interactiveSignIn && !signedIn, verifiedSignIn:signedIn?.wallet || null });
      activated=true;
      closeDialog('mobile-wallet-dialog');
      showToast(signedIn ? 'Phantom connected and signed in' : `Phantom connected. Sign in when using protected features.${signInNote}`);
    } catch (error) {
      if(!activated&&savedSession){try{if(storage().getItem(MOBILE_WALLET_SESSION_KEY)===savedSession)storage().removeItem(MOBILE_WALLET_SESSION_KEY);}catch{}}
      const label=document.querySelector('#mobile-wallet-qr-label'); if(label?.closest('dialog')?.open)label.textContent=error.message; showToast(error.message || 'Phantom connection failed.');
    }
  }
  async function restoreMobileWallet(){
    if (getWallet() || wasWalletManuallyDisconnected()) return false;
    try { const stored=JSON.parse(storage().getItem(MOBILE_WALLET_SESSION_KEY)||'null'); if(!stored)return false; activateWallet(await createMobileWalletProvider(stored), 'Phantom mobile wallet restored', { interactiveSignIn:false }); return true; }
    catch { try { storage().removeItem(MOBILE_WALLET_SESSION_KEY); } catch { /* Storage may also prevent cleanup; no session was restored. */ } return false; }
  }
  function cancel() {
    mobileWalletRequestVersion++;
    closeDialog('mobile-wallet-dialog');
  }

  async function copyLink() {
    if (!mobileWalletLink) return;
    try { await navigator.clipboard.writeText(mobileWalletLink); showToast('Phantom request link copied'); }
    catch { showToast('Could not copy the Phantom request link.'); }
  }

  return { open: openMobileWalletDialog, restore: restoreMobileWallet, cancel, copyLink };
}
