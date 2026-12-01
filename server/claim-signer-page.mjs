import { randomBytes } from "node:crypto";

export function renderClaimSignerPage(id) {
  const nonce = randomBytes(18).toString('base64');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="dark"><title>Sign richpad.fun claim</title><style>
*{box-sizing:border-box}
body{margin:0;background:#101015;color:#f5f4f8;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:500px;margin:0 auto;padding:28px 22px max(28px,env(safe-area-inset-bottom))}
.brand{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:23px;border-bottom:1px solid #292830;font-size:15px;font-weight:650;letter-spacing:-.3px}
.network{display:inline-flex;align-items:center;gap:6px;color:#bdb9ca;font-size:12px;font-weight:500;letter-spacing:0}
.network::before{content:"";width:6px;height:6px;border-radius:50%;background:#b4a3ff}
.intro{padding:30px 0 24px}
.eyebrow{margin:0 0 8px;color:#b9a7ff;font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase}
h1{margin:0;font-size:clamp(27px,7vw,34px);line-height:1.2;font-weight:650;letter-spacing:-1px}
.intro p:last-child{margin:12px 0 0;color:#aaa6b8;font-size:14px;line-height:1.7}
.card{margin-bottom:12px;border:1px solid #302d3a;border-radius:16px;background:#19181f;overflow:hidden}
.wallet-card{padding:18px}
.label{display:block;margin:0 0 10px;color:#c6c1d2;font-size:12px;font-weight:600}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}
#wallet{display:block;color:#eeebf5;font-size:13px;line-height:1.75}
#wallet,#policy-mint{display:block;max-width:32ch}
.hint{margin:10px 0 0;color:#9993a8;font-size:12px}
[hidden]{display:none}
.policy-card{padding:18px}
.policy-card dl{margin:0;display:grid;gap:14px}
.policy-card dt{margin-bottom:4px;color:#aaa6b8;font-size:12px}
.policy-card dd{margin:0;font-size:13px;overflow-wrap:anywhere}
.policy-card .hint{padding-top:12px;border-top:1px solid #302d3a}
summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 18px;cursor:pointer;list-style:none;font-size:14px;font-weight:600}
summary::-webkit-details-marker{display:none}
summary::after{content:"+";color:#b9a7ff;font-size:20px;line-height:1}
details[open] summary::after{content:"−"}
.message-body{padding:0 18px 18px;border-top:1px solid #302d3a}
.message-body p{margin:14px 0 12px;color:#aaa6b8;font-size:12px}
pre{margin:0;max-height:260px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:14px;border:1px solid #292632;border-radius:10px;background:#111015;color:#c9c3d7;font-size:12px;line-height:1.7;tab-size:2}
.actions{padding-top:12px}
button{display:block;width:100%;min-height:54px;padding:14px 16px;border:1px solid transparent;border-radius:12px;background:#b9a7ff;color:#191125;font:650 14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer}
button:hover:not(:disabled){background:#c8baff}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,summary:focus-visible{outline:2px solid #d8cdff;outline-offset:4px}
#status{margin:14px 4px 0;color:#b3adbf;font-size:12px;line-height:1.7;text-align:center;overflow-wrap:anywhere}
footer{margin-top:26px;padding-top:18px;border-top:1px solid #292830;color:#898394;font-size:11px;text-align:center}
@media(min-width:600px){main{padding-top:48px}.intro{padding-top:36px}}
</style></head><body><main>
<header class="brand"><span>richpad.fun</span><span class="network" id="network-label">Solana</span></header>
<section class="intro" aria-labelledby="claim-title"><p class="eyebrow">Wallet verification</p><h1 id="claim-title">Sign your Solana claim</h1><p>Review your wallet and claim message, then approve the signature in Phantom.</p></section>
<section class="card wallet-card" aria-labelledby="wallet-label"><h2 class="label" id="wallet-label">Expected wallet</h2><code id="wallet">Loading…</code><p class="hint">Select this wallet in Phantom to continue.</p></section>
<section class="card policy-card" id="request-details" aria-labelledby="policy-label" hidden><h2 class="label" id="policy-label">Launch details</h2><dl><div><dt>Token mint</dt><dd><code id="policy-mint"></code></dd></div><div id="policy-lock-row" hidden><dt>Developer token lock</dt><dd id="policy-lock"></dd></div></dl><p class="hint">Selected details from your request. Review the exact message for the full policy.</p></section>
<details class="card"><summary>Review exact message</summary><div class="message-body"><p>This is the exact message Phantom will ask you to sign.</p><pre tabindex="0" aria-label="Exact claim message"><code id="message">Loading…</code></pre></div></details>
<section class="actions" aria-label="Sign claim"><button id="sign" disabled>Connect and sign in Phantom</button><p id="status" role="status">Loading request…</p></section>
<footer>The signature will be sent to your richpad.fun desktop tab.</footer>
</main><script nonce="${nonce}">
const id='${id}';
const status=document.querySelector('#status');
const button=document.querySelector('#sign');
let request;
function showRequestDetails(message){
  if(!message.startsWith('funded.app launch policy v1\\n'))return;
  let policy;try{policy=JSON.parse(message.slice(message.indexOf('\\n')+1))}catch{return}
  if(!policy||typeof policy.mint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(policy.mint))return;
  document.querySelector('#claim-title').textContent='Review your launch policy';
  document.querySelector('.eyebrow').textContent='Launch authorization';
  document.querySelector('.intro p:last-child').textContent='Confirm the wallet and launch details, then approve the message in Phantom.';
  document.querySelector('#policy-mint').textContent=policy.mint;
  const network=policy.cluster==='devnet'?'Devnet · test SOL':policy.cluster==='mainnet-beta'?'Mainnet · real SOL':null;
  if(network)document.querySelector('#network-label').textContent=network;
  if([300,21600,43200,86400,172800].includes(policy.developerLockSeconds)){
    document.querySelector('#policy-lock').textContent=policy.developerLockSeconds===300?'5 minutes':policy.developerLockSeconds/3600+' hours';
    document.querySelector('#policy-lock-row').hidden=false;
  }
  document.querySelector('#request-details').hidden=false;
}
fetch('/api/mobile-wallet/sign-request/'+id,{cache:'no-store'}).then(async response=>{if(!response.ok)throw new Error('Signing request expired. Start again on the desktop.');request=await response.json();document.querySelector('#wallet').textContent=request.publicKey;document.querySelector('#message').textContent=request.message;showRequestDetails(request.message);button.disabled=false;status.textContent='Review the wallet and message, then tap Connect and sign.'}).catch(error=>status.textContent=error.message);
button.addEventListener('click',async()=>{button.disabled=true;try{const provider=window.phantom?.solana||window.solana;if(!provider?.signMessage)throw new Error('Open this page inside Phantom on your phone.');const connected=await provider.connect();const address=String(connected?.publicKey||provider.publicKey||'');if(address!==request.publicKey)throw new Error('Wrong wallet selected. Switch Phantom to '+request.publicKey+' and try again.');status.textContent='Approve the message in Phantom…';const signed=await provider.signMessage(new TextEncoder().encode(request.message),'utf8');const bytes=signed.signature||signed;if(!bytes||bytes.length!==64)throw new Error('Phantom did not return a valid signature.');const signature= btoa(Array.from(bytes,byte=>String.fromCharCode(byte)).join(''));const response=await fetch('/api/mobile-wallet/sign/'+id,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({signature})});if(!response.ok)throw new Error((await response.json()).error||'Could not send the signature to the desktop.');status.textContent='Signature received. Return to the richpad.fun desktop tab.'}catch(error){status.textContent=error.message||'Signing failed.';button.disabled=false}});
  </script></body></html>`;
  return { html, nonce };
}

