import { renderClaimSignerPage as signerPage } from "./claim-signer-page.mjs";
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { ComputeBudgetProgram, SystemProgram, Transaction, VersionedTransaction } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { inspectPhantomTradeTransaction,validatePhantomLaunchSigning,verifyPhantomLaunchSignatures,verifyPhantomClaimSignatures } from '../phantom-mobile-crypto.js';
import { renderTradeSignerPage } from './trade-signer-page.mjs';
import {ACCEPTED_DEVELOPER_LOCK_PERIODS as DEVELOPER_TOKEN_LOCK_PERIODS} from '../developer-lock-period.js';

const FLOW_ID = /^[a-f0-9]{48}$/;
const POLL_TOKEN = /^[a-f0-9]{64}$/;
const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const SIGNATURE_B64 = /^[A-Za-z0-9+/]{86}==$/;
const MAX_FLOWS = 256;
const FLOW_TTL_MS = 5 * 60_000;
const TRADE_RESULT_TTL_MS = 15 * 60_000;
const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const JUPITER_PROGRAMS = new Set([JUPITER_PROGRAM_ID, ComputeBudgetProgram.programId, SystemProgram.programId,
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map(String));
const WEB3_BROWSER_SCRIPT = readFileSync(createRequire(import.meta.url).resolve('@solana/web3.js/lib/index.iife.min.js'));
const parseTransaction = bytes => { const parsed = VersionedTransaction.deserialize(bytes); return parsed.version === 'legacy' ? Transaction.from(bytes) : parsed; };
const payerOf = transaction => transaction instanceof VersionedTransaction ? transaction.message.staticAccountKeys[0]?.toBase58() : transaction.feePayer?.toBase58();
const coSignatures = (transaction, payer) => transaction instanceof VersionedTransaction
  ? transaction.signatures.slice(0, transaction.message.header.numRequiredSignatures).map((signature,index) => ({ publicKey:transaction.message.staticAccountKeys[index], signature })).filter(row => row.publicKey.toBase58() !== payer && row.signature.some(byte => byte !== 0))
  : transaction.signatures.filter(row => row.publicKey.toBase58() !== payer && row.signature);
const serializedMessage = transaction => transaction instanceof VersionedTransaction ? transaction.message.serialize() : transaction.serializeMessage();
const payerSignature = (transaction, payer) => transaction instanceof VersionedTransaction
  ? transaction.message.staticAccountKeys[0]?.toBase58() === payer ? transaction.signatures[0] : null
  : transaction.signatures.find(entry => entry.publicKey.toBase58() === payer)?.signature;

function validTradeSummary(summary) {
  if(summary?.kind==='claim')return ['mint','recipient'].every(name=>summary[name]===undefined
    ||typeof summary[name]==='string'&&B58.test(summary[name])&&bs58.decode(summary[name]).length===32)
    &&(summary.tokenSymbol===undefined||typeof summary.tokenSymbol==='string'&&summary.tokenSymbol.trim().length>0
      &&summary.tokenSymbol.length<=16&&!/[\x00-\x1f<>]/.test(summary.tokenSymbol))
    &&(summary.amountLamports===undefined||typeof summary.amountLamports==='string'&&/^[1-9]\d{0,19}$/.test(summary.amountLamports));
  if(summary?.kind==='launch'){
    if(summary.stepKind!==undefined&&!['initialize-mint-router','launch','promotion-burn','developer-buy'].includes(summary.stepKind))return false;
    if(summary.stepKind==='promotion-burn'&&['burnTokenAmount','burnMint'].some(name=>summary[name]===undefined))return false;
    if(summary.stepKind==='developer-buy'&&['paymentAmount','maximumPaymentAmount','paymentDecimals','paymentUnit','developerBaseUnits','tokenDecimals'].some(name=>summary[name]===undefined))return false;
    if(summary.burnTokenAmount!==undefined&&(typeof summary.burnTokenAmount!=='string'
      ||!/^\d{1,20}(?:\.\d{1,12})?$/.test(summary.burnTokenAmount)||Number(summary.burnTokenAmount)<=0))return false;
    if(summary.burnMint!==undefined&&(typeof summary.burnMint!=='string'||!B58.test(summary.burnMint)||bs58.decode(summary.burnMint).length!==32))return false;
    for(const name of ['paymentAmount','maximumPaymentAmount','developerBaseUnits'])
      if(summary[name]!==undefined&&(typeof summary[name]!=='string'||!/^\d{1,32}$/.test(summary[name])))return false;
    if(summary.paymentAmount!==undefined&&summary.maximumPaymentAmount!==undefined
      &&BigInt(summary.maximumPaymentAmount)<BigInt(summary.paymentAmount))return false;
    if(summary.paymentDecimals!==undefined&&(!Number.isInteger(summary.paymentDecimals)||summary.paymentDecimals<0||summary.paymentDecimals>12))return false;
    if(summary.paymentUnit!==undefined&&(typeof summary.paymentUnit!=='string'||!summary.paymentUnit.trim()
      ||summary.paymentUnit.length>24||/[\x00-\x1f<>]/.test(summary.paymentUnit)))return false;
    if(summary.tokenDecimals!==undefined&&(!Number.isInteger(summary.tokenDecimals)||summary.tokenDecimals<0||summary.tokenDecimals>9))return false;
    if(summary.stepKind==='developer-buy'&&(BigInt(summary.paymentAmount)<=0n||BigInt(summary.developerBaseUnits)<=0n))return false;
  }
  if (summary?.kind === 'launch') return typeof summary.mint === 'string' && B58.test(summary.mint) && bs58.decode(summary.mint).length === 32
    && typeof summary.vault === 'string' && B58.test(summary.vault) && bs58.decode(summary.vault).length === 32
    && typeof summary.tokenName === 'string' && summary.tokenName.trim().length > 0 && summary.tokenName.length <= 80 && !/[\x00-\x1f<>]/.test(summary.tokenName)
    && typeof summary.tokenSymbol === 'string' && /^[A-Z0-9]{1,10}$/.test(summary.tokenSymbol)
    && typeof summary.reserveTokens === 'string' && /^\d{1,12}$/.test(summary.reserveTokens) && Number(summary.reserveTokens) > 0
    && (summary.developerLockSeconds==null || DEVELOPER_TOKEN_LOCK_PERIODS.includes(summary.developerLockSeconds))
    && typeof summary.expectedSol === 'string' && /^\d+(?:\.\d{1,9})?$/.test(summary.expectedSol)
    && typeof summary.maximumSol === 'string' && /^\d+(?:\.\d{1,9})?$/.test(summary.maximumSol)
    && Number(summary.maximumSol) >= Number(summary.expectedSol);
  if (!summary || !['buy', 'sell'].includes(summary.side)) return false;
  const amount = value => typeof value === 'string' && value.length <= 32 && /^\d+(?:\.\d{1,9})?$/.test(value) && Number.isFinite(Number(value)) && Number(value) >= 0;
  if (typeof summary.mint !== 'string' || !B58.test(summary.mint) || bs58.decode(summary.mint).length !== 32
    || typeof summary.tokenName !== 'string' || !summary.tokenName.trim() || summary.tokenName.length > 80 || /[\x00-\x1f<>]/.test(summary.tokenName)
    || typeof summary.tokenSymbol !== 'string' || !summary.tokenSymbol.trim() || summary.tokenSymbol.length > 16 || /[\x00-\x1f<>]/.test(summary.tokenSymbol)
    || !amount(summary.tokenAmount) || Number(summary.tokenAmount) <= 0 || !amount(summary.appFeeSol)) return false;
  if (summary.side === 'sell') return amount(summary.expectedSol) && amount(summary.minimumSol) && Number(summary.expectedSol) >= Number(summary.minimumSol) && Number(summary.minimumSol) > 0;
  if (!amount(summary.spendSol) || !amount(summary.maximumSpendSol) || !amount(summary.targetTotalSol) || !amount(summary.maximumTotalSol)
    || Number(summary.spendSol) <= 0 || !amount(summary.minimumTokenAmount) || Number(summary.tokenAmount) < Number(summary.minimumTokenAmount)) return false;
  const lamports = value => { const [whole, fraction = ''] = value.split('.'); return BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0') || '0'); };
  return lamports(summary.maximumSpendSol) >= lamports(summary.spendSol)
    && lamports(summary.targetTotalSol) === lamports(summary.spendSol) + lamports(summary.appFeeSol)
    && lamports(summary.maximumTotalSol) === lamports(summary.maximumSpendSol) + lamports(summary.appFeeSol);
}

function canRefreshJupiterSwap(tx, request) {
  const { summary, lastValidBlockHeight } = request;
  if (tx.version !== 0 || tx.message.header.numRequiredSignatures !== 1 || tx.signatures.length !== 1
    || tx.signatures[0].some(byte => byte !== 0) || payerOf(tx) !== request.publicKey
    || summary?.kind !== undefined || summary?.quoteMint !== String(NATIVE_MINT) || !validTradeSummary(summary)
    || !Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight <= 0) return false;
  const programs = tx.message.compiledInstructions.map(ix => String(tx.message.staticAccountKeys[ix.programIdIndex]));
  return programs.includes(JUPITER_PROGRAM_ID) && programs.every(program => JUPITER_PROGRAMS.has(program));
}

function finalizedTradeOutcome(transaction, wallet, mint) {
  if (!transaction?.meta || !transaction?.transaction?.message) return null;
  if (transaction.meta.err) return { state:'failed', slot:transaction.slot, error:'The Solana transaction finalized with an error.' };
  const keys = transaction.transaction.message.accountKeys || transaction.transaction.message.staticAccountKeys || [];
  const walletIndex = keys.findIndex(key => String(key.pubkey || key) === wallet);
  if (walletIndex < 0) return { state:'failed', slot:transaction.slot, error:'The finalized transaction did not contain the expected wallet.' };
  const solDeltaLamports = BigInt(transaction.meta.postBalances[walletIndex]) - BigInt(transaction.meta.preBalances[walletIndex]);
  const tokenAmount = balances => (balances || []).filter(balance => balance.owner === wallet && balance.mint === mint)
    .reduce((total, balance) => total + BigInt(balance.uiTokenAmount.amount), 0n);
  const tokenBalances = [...(transaction.meta.postTokenBalances || []), ...(transaction.meta.preTokenBalances || [])].filter(balance => balance.owner === wallet && balance.mint === mint);
  return {
    state:'finalized', slot:transaction.slot, solDeltaLamports:String(solDeltaLamports),
    ...(mint ? { tokenDeltaRaw:String(tokenAmount(transaction.meta.postTokenBalances) - tokenAmount(transaction.meta.preTokenBalances)), tokenDecimals:tokenBalances[0]?.uiTokenAmount?.decimals ?? null } : {}),
  };
}

function reply(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(data));
}

function formatSolLamports(value) {
  const lamports = BigInt(value);
  return `${lamports / 1_000_000_000n}.${(lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '') || '0'}`;
}

function tradeSignatureFailure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function tradeInstructionDifference(expected, actual) {
  if (expected instanceof VersionedTransaction || actual instanceof VersionedTransaction) return {
    versioned:true, expectedMessageBytes:serializedMessage(expected).length,
    actualMessageBytes:serializedMessage(actual).length,
    messageChanged:!Buffer.from(serializedMessage(expected)).equals(Buffer.from(serializedMessage(actual))),
  };
  const programs = transaction => transaction.instructions.map(instruction => instruction.programId.toBase58());
  return {
    feePayerChanged: !expected.feePayer?.equals(actual.feePayer),
    blockhashChanged: expected.recentBlockhash !== actual.recentBlockhash,
    expectedPrograms: programs(expected),
    actualPrograms: programs(actual),
    firstChangedInstruction: expected.instructions.findIndex((instruction, index) => {
      const other = actual.instructions[index];
      return !other || !instruction.programId.equals(other.programId)
        || !Buffer.from(instruction.data).equals(Buffer.from(other.data))
        || instruction.keys.length !== other.keys.length
        || instruction.keys.some((key, keyIndex) => !key.pubkey.equals(other.keys[keyIndex].pubkey)
          || key.isSigner !== other.keys[keyIndex].isSigner || key.isWritable !== other.keys[keyIndex].isWritable);
    }),
  };
}

const TRADE_SIGNATURE_ERRORS = Object.freeze({
  'invalid-encoding':'Phantom returned an unreadable signed transaction. Nothing was submitted.',
  'blockhash-changed':'Phantom changed the Solana blockhash during signing. Nothing was submitted.',
  'fee-payer-changed':'Phantom changed the trade fee payer during signing. Nothing was submitted.',
  'instructions-changed':'Phantom changed the trade instructions during signing. Nothing was submitted.',
  'unsafe-compute-budget':'Phantom added an unsupported compute-budget instruction. Nothing was submitted.',
  'priority-fee-too-high':'Phantom added a priority fee above the Solana safety limit. Nothing was submitted.',
  'wallet-signature-missing':'Phantom did not sign with the connected wallet. Nothing was submitted.',
  'wallet-signature-invalid':'The connected wallet signature did not verify. Nothing was submitted.',
  'other-signature-invalid':'The returned transaction has an invalid or missing additional signature. Nothing was submitted.',
});

// Shown on the phone after Phantom approves a connection. If the desktop asks
// for a sign-in right away, this page opens it in Phantom: no second scan.
function connectedPage(id, nonce) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>richpad.fun · Phantom connected</title><style>body{font:16px system-ui;padding:2rem;background:#15121f;color:#fff;max-width:34rem;margin:auto}a{display:block;margin-top:1.2rem;padding:1rem;border-radius:.7rem;background:#f4a340;color:#171125;font-weight:700;text-align:center;text-decoration:none}p{line-height:1.5;color:#d4cce5}</style><h1>Wallet connected</h1><p id="status">Connection approved. Return to the desktop tab to finish connecting. Keep this page open if you request another wallet action.</p><a id="next" hidden>Continue to sign in</a><script nonce="${nonce}">
const status=document.querySelector('#status'),next=document.querySelector('#next'),until=Date.now()+180000;let opened=false;
async function poll(){try{const response=await fetch('/api/mobile-wallet/next/${id}',{cache:'no-store'});const data=response.ok?await response.json():{status:'expired'};
if(data.status==='ready'){next.href=data.openUrl;next.hidden=false;status.textContent='The desktop asked you to sign in. Tap Continue, then approve the message in Phantom.';if(!opened){opened=true;location.href=data.openUrl}}
else if(data.status==='complete'){next.hidden=true;status.textContent='Signed in. Return to the richpad.fun desktop tab. You can close this page.';return}
else if(data.status==='expired'){next.hidden=true;status.textContent='Return to the richpad.fun desktop tab. You can close this page.';return}}catch{}
if(Date.now()<until)setTimeout(poll,1500);else status.textContent='Return to the richpad.fun desktop tab. You can close this page.'}
poll();
</script>`;
}

export function createMobileWalletRelay({ appOrigin, now = Date.now, getLatestBlockhash = null, getFinalizedTransaction = null } = {}) {
  if (!appOrigin || new URL(appOrigin).origin !== appOrigin) throw new Error('A fixed app origin is required for mobile wallet callbacks.');
  const flows = new Map();
  const sweep = () => {
    for (const [id, flow] of flows) if (flow.expiresAt <= now()) flows.delete(id);
  };
  return {
    async handle(req, res, url, readBody) {
      const register = url.pathname === '/api/mobile-wallet/relay';
      const match = url.pathname.match(/^\/api\/mobile-wallet\/(callback|relay)\/([a-f0-9]{48})$/);
      const sign = url.pathname.match(/^\/api\/mobile-wallet\/(sign|sign-request)\/([a-f0-9]{48})$/);
      const linkRoute = url.pathname.match(/^\/api\/mobile-wallet\/(link|open)\/([a-f0-9]{48})$/);
      const trade = url.pathname.match(/^\/api\/mobile-wallet\/(trade|trade-request|trade-refresh)\/([a-f0-9]{48})$/);
      const tradeStatus = url.pathname.match(/^\/api\/mobile-wallet\/trade-status\/([a-f0-9]{48})$/);
      const browserScript = url.pathname === '/api/mobile-wallet/web3.js';
      const next = url.pathname.match(/^\/api\/mobile-wallet\/next\/([a-f0-9]{48})$/);
      if (!register && !match && !sign && !linkRoute && !trade && !tradeStatus && !browserScript && !next) return false;
      sweep();
      if (browserScript && req.method === 'GET') {
        res.writeHead(200, { 'content-type':'text/javascript; charset=utf-8', 'cache-control':'public, max-age=86400', 'x-content-type-options':'nosniff' });
        res.end(WEB3_BROWSER_SCRIPT);
        return true;
      }
      if (register && req.method === 'POST') {
        if (req.headers.origin !== appOrigin) { reply(res, 403, { error: 'Open the wallet request from the app origin.' }); return true; }
        if (flows.size >= MAX_FLOWS) { reply(res, 429, { error: 'Too many active wallet requests.' }); return true; }
        const input = await readBody(req);
        if (!FLOW_ID.test(input.id || '') || !POLL_TOKEN.test(input.pollToken || '')) { reply(res, 400, { error: 'Invalid wallet request.' }); return true; }
        if (flows.has(input.id)) { reply(res, 409, { error: 'Wallet request already exists.' }); return true; }
        const signRequest = input.signRequest;
        if (signRequest !== undefined && (!signRequest || typeof signRequest.message !== 'string' || signRequest.message.length < 1 || signRequest.message.length > 8192 || typeof signRequest.publicKey !== 'string' || !B58.test(signRequest.publicKey) || bs58.decode(signRequest.publicKey).length !== 32)) { reply(res, 400, { error: 'Invalid signing request.' }); return true; }
        const transactionRequest = input.transactionRequest;
        if (signRequest && transactionRequest) { reply(res, 400, { error:'Choose one wallet request.' }); return true; }
        if (transactionRequest !== undefined) {
          try {
            if (!transactionRequest || typeof transactionRequest.publicKey !== 'string' || !B58.test(transactionRequest.publicKey) || bs58.decode(transactionRequest.publicKey).length !== 32 || typeof transactionRequest.transaction !== 'string' || transactionRequest.transaction.length > 4000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(transactionRequest.transaction)) throw new Error('Invalid transaction request.');
            const unsigned = parseTransaction(Buffer.from(transactionRequest.transaction, 'base64'));
            if (payerOf(unsigned) !== transactionRequest.publicKey) throw new Error('Invalid fee payer.');
            const message = serializedMessage(unsigned);
            const otherSignatures = coSignatures(unsigned, transactionRequest.publicKey);
            if (otherSignatures.some(entry => !nacl.sign.detached.verify(message, entry.signature, entry.publicKey.toBytes()))) throw new Error('Invalid transaction co-signature.');
            if (otherSignatures.length && (!Number.isSafeInteger(transactionRequest.lastValidBlockHeight) || transactionRequest.lastValidBlockHeight <= 0)) throw new Error('Missing signed transaction expiry.');
            if (transactionRequest.summary !== undefined && !validTradeSummary(transactionRequest.summary)) throw new Error('Invalid trade review.');
            if(transactionRequest.launchSigning!==undefined){
              if(transactionRequest.summary?.kind!=='launch'||!Number.isSafeInteger(transactionRequest.lastValidBlockHeight)
                ||transactionRequest.lastValidBlockHeight<=0)throw new Error('Missing launch review or expiry.');
              validatePhantomLaunchSigning(unsigned,transactionRequest.publicKey,transactionRequest.launchSigning);
            }
          } catch { reply(res, 400, { error:'Invalid transaction request.' }); return true; }
        }
        flows.set(input.id, { pollToken: input.pollToken, expiresAt: now() + FLOW_TTL_MS, result: null, signRequest: signRequest || null, transactionRequest:transactionRequest || null, preSigned: Boolean(transactionRequest && coSignatures(parseTransaction(Buffer.from(transactionRequest.transaction, 'base64')), transactionRequest.publicKey).length), submittedSignature:null, outcome:null, nextStatusCheckAt:0 });
        if(transactionRequest?.launchSigning!==undefined)flows.get(input.id).lastValidBlockHeight=transactionRequest.lastValidBlockHeight;
        reply(res, 201, { callbackUrl: `${appOrigin}/api/mobile-wallet/callback/${input.id}`, expiresInSeconds: FLOW_TTL_MS / 1000 });
        return true;
      }
      // One scan: after Phantom approves a connection, the desktop hands its first
      // signing request to that connection; the phone page still open from the
      // connect callback picks it up and opens the signer in Phantom.
      if (next && req.method === 'POST') {
        const flow = flows.get(next[1]);
        const provided = String(req.headers['x-mobile-wallet-token'] || '');
        if (req.headers.origin !== appOrigin || !flow || flow.signRequest || flow.transactionRequest || !flow.result || flow.result.errorCode || flow.next || !POLL_TOKEN.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(flow.pollToken))) { reply(res, 404, { error:'Wallet request unavailable.' }); return true; }
        const input = await readBody(req);
        const target = FLOW_ID.test(input.next || '') ? flows.get(input.next) : null;
        if (!target?.signRequest || target.result) { reply(res, 400, { error:'Invalid signing request.' }); return true; }
        flow.next = input.next;
        reply(res, 200, { status:'handed-off' });
        return true;
      }
      if (next && req.method === 'GET') {
        const flow = flows.get(next[1]);
        const target = flow?.next ? flows.get(flow.next) : null;
        res.setHeader('cache-control', 'no-store');
        if (!flow || flow.signRequest || flow.transactionRequest) { reply(res, 404, { error:'Wallet request unavailable.' }); return true; }
        if (!target) { reply(res, 200, { status: flow.next ? 'expired' : 'pending' }); return true; }
        if (target.result) { reply(res, 200, { status:'complete' }); return true; }
        const signerUrl = `${appOrigin}/api/mobile-wallet/sign/${flow.next}`;
        reply(res, 200, { status:'ready', openUrl:`https://phantom.app/ul/browse/${encodeURIComponent(signerUrl)}?ref=${encodeURIComponent(appOrigin)}` });
        return true;
      }
      if (linkRoute?.[1] === 'link' && req.method === 'POST') {
        const flow = flows.get(linkRoute[2]);
        const provided = String(req.headers['x-mobile-wallet-token'] || '');
        if (req.headers.origin !== appOrigin || !flow || flow.result || !POLL_TOKEN.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(flow.pollToken))) { reply(res, 404, { error:'Wallet request unavailable.' }); return true; }
        const input = await readBody(req);
        let target;
        try { target = new URL(input.link); } catch { reply(res, 400, { error:'Invalid Phantom link.' }); return true; }
        if (input.link.length > 10000 || target.origin !== 'https://phantom.app' || target.pathname !== '/ul/v1/signTransaction' || target.searchParams.get('redirect_link') !== `${appOrigin}/api/mobile-wallet/callback/${linkRoute[2]}` || !target.searchParams.has('payload') || !target.searchParams.has('nonce') || !target.searchParams.has('dapp_encryption_public_key')) { reply(res, 400, { error:'Invalid Phantom transaction link.' }); return true; }
        flow.link = target.toString();
        reply(res, 200, { openUrl:`${appOrigin}/api/mobile-wallet/open/${linkRoute[2]}` });
        return true;
      }
      if (linkRoute?.[1] === 'open' && req.method === 'GET') {
        const flow = flows.get(linkRoute[2]);
        if (!flow?.link || flow.result) { reply(res, 404, { error:'Wallet request unavailable.' }); return true; }
        res.writeHead(302, { location:flow.link, 'cache-control':'no-store', 'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff' });
        res.end();
        return true;
      }
      if (sign?.[1] === 'sign-request' && req.method === 'GET') {
        const flow = flows.get(sign[2]);
        if (!flow?.signRequest || flow.result) { reply(res, 404, { error: 'Signing request unavailable.' }); return true; }
        reply(res, 200, flow.signRequest);
        return true;
      }
      if (sign?.[1] === 'sign' && req.method === 'GET') {
        const flow = flows.get(sign[2]);
        if (!flow?.signRequest || flow.result) { reply(res, 404, { error: 'Signing request unavailable.' }); return true; }
        const { html, nonce } = signerPage(sign[2]);
        res.writeHead(200, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store', 'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff', 'content-security-policy':`default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'` });
        res.end(html);
        return true;
      }
      if (sign?.[1] === 'sign' && req.method === 'POST') {
        const flow = flows.get(sign[2]);
        if (req.headers.origin !== appOrigin) { reply(res, 403, { error:'Open the signer on richpad.fun.' }); return true; }
        if (!flow?.signRequest || flow.result) { reply(res, 404, { error:'Signing request unavailable.' }); return true; }
        const input = await readBody(req);
        const encoded = String(input.signature || '');
        const signature = SIGNATURE_B64.test(encoded) ? Buffer.from(encoded, 'base64') : null;
        const message = new TextEncoder().encode(flow.signRequest.message);
        const publicKey = bs58.decode(flow.signRequest.publicKey);
        if (!signature || signature.length !== nacl.sign.signatureLength || !nacl.sign.detached.verify(message, signature, publicKey)) { reply(res, 400, { error:'Signature does not match the selected wallet and message.' }); return true; }
        flow.result = { signature:bs58.encode(signature), publicKey:flow.signRequest.publicKey, source:'phantom-injected' };
        reply(res, 200, { status:'complete' });
        return true;
      }
      if (tradeStatus && req.method === 'POST') {
        const flow = flows.get(tradeStatus[1]);
        const provided = String(req.headers['x-mobile-wallet-token'] || '');
        if (req.headers.origin !== appOrigin || !flow?.transactionRequest || !flow.result?.transaction || !POLL_TOKEN.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(flow.pollToken))) { reply(res, 404, { error:'Trade status unavailable.' }); return true; }
        const input = await readBody(req);
        const signature = String(input.signature || '');
        let expectedSignature;
        try {
          const signed = parseTransaction(bs58.decode(flow.result.transaction));
          expectedSignature = bs58.encode(payerSignature(signed, flow.transactionRequest.publicKey));
        } catch { reply(res, 400, { error:'Signed transaction is unavailable.' }); return true; }
        if (signature !== expectedSignature) { reply(res, 400, { error:'Signature does not match the signed trade.' }); return true; }
        flow.submittedSignature = signature;
        flow.expiresAt = now() + TRADE_RESULT_TTL_MS;
        reply(res, 200, { status:'submitted', signature });
        return true;
      }
      if (tradeStatus && req.method === 'GET') {
        const flow = flows.get(tradeStatus[1]);
        if (!flow?.transactionRequest) { reply(res, 404, { error:'Trade status unavailable.' }); return true; }
        if (flow.submittedSignature && !flow.outcome && typeof getFinalizedTransaction === 'function' && now() >= flow.nextStatusCheckAt) {
          flow.nextStatusCheckAt = now() + 3000;
          try {
            const finalized = await getFinalizedTransaction(flow.submittedSignature);
            if (finalized) flow.outcome = finalizedTradeOutcome(finalized, flow.transactionRequest.publicKey, flow.transactionRequest.summary?.mint || null);
          } catch { /* Keep the submitted state while the Solana RPC is unavailable. */ }
        }
        reply(res, 200, { status:flow.outcome?.state || (flow.submittedSignature ? 'submitted' : flow.result ? 'signed' : 'review'), ...(flow.submittedSignature ? { signature:flow.submittedSignature } : {}), ...(flow.outcome || {}) });
        return true;
      }
      if (trade?.[1] === 'trade-request' && req.method === 'GET') {
        const flow = flows.get(trade[2]);
        if (!flow?.transactionRequest || flow.result) { reply(res, 404, { error:'Trade request unavailable.' }); return true; }
        reply(res, 200, flow.transactionRequest);
        return true;
      }
      if (trade?.[1] === 'trade-refresh' && req.method === 'POST') {
        if (req.headers.origin !== appOrigin) { reply(res, 403, { error:'Open the signer on richpad.fun.' }); return true; }
        const flow = flows.get(trade[2]);
        if (!flow?.transactionRequest || flow.result) { reply(res, 404, { error:'Trade request unavailable.' }); return true; }
        if (flow.preSigned || flow.transactionRequest.launchSigning!==undefined) {
          // Changing the blockhash would invalidate the mint's existing signature.
          flow.lastValidBlockHeight = flow.transactionRequest.lastValidBlockHeight;
          reply(res, 200, flow.transactionRequest);
          return true;
        }
        if (typeof getLatestBlockhash !== 'function') { reply(res, 503, { error:'Solana blockhash refresh is unavailable.' }); return true; }
        try {
          const original = flow.transactionRequest;
          const unsigned = parseTransaction(Buffer.from(original.transaction, 'base64'));
          const versioned = unsigned instanceof VersionedTransaction;
          // A v0 swap may update only its blockhash. Never invalidate a payer
          // signature, refresh a missing co-signer or reinterpret a claim/launch.
          if (versioned && !canRefreshJupiterSwap(unsigned, original))
            throw new Error('Not an unsigned single-wallet Jupiter swap.');
          const latest = await getLatestBlockhash();
          if (!B58.test(latest?.blockhash || '') || bs58.decode(latest.blockhash).length !== 32 || !Number.isSafeInteger(latest.lastValidBlockHeight) || latest.lastValidBlockHeight <= 0) throw new Error('Invalid Solana blockhash.');
          if (flows.get(trade[2]) !== flow || flow.result || flow.expiresAt <= now() || flow.transactionRequest !== original)
            throw new Error('Wallet request already completed or superseded.');
          if (versioned) unsigned.message.recentBlockhash = latest.blockhash;
          else unsigned.recentBlockhash = latest.blockhash;
          const bytes = versioned ? unsigned.serialize() : unsigned.serialize({ requireAllSignatures:false, verifySignatures:false });
          flow.transactionRequest = { ...original, transaction:Buffer.from(bytes).toString('base64'), lastValidBlockHeight:latest.lastValidBlockHeight };
          flow.lastValidBlockHeight = latest.lastValidBlockHeight;
          reply(res, 200, flow.transactionRequest);
        } catch { reply(res, 503, { error:'Could not refresh the Solana transaction. Try again.' }); }
        return true;
      }
      if (trade?.[1] === 'trade' && req.method === 'GET') {
        const flow = flows.get(trade[2]);
        if (!flow?.transactionRequest || flow.result) { reply(res, 404, { error:'Trade request unavailable.' }); return true; }
        const { html, nonce } = renderTradeSignerPage(trade[2]);
        res.writeHead(200, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store', 'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff', 'content-security-policy':`default-src 'none'; connect-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'unsafe-inline'` });
        res.end(html);
        return true;
      }
      if (trade?.[1] === 'trade' && req.method === 'POST') {
        const flow = flows.get(trade[2]);
        if (req.headers.origin !== appOrigin) { reply(res, 403, { error:'Open the signer on richpad.fun.' }); return true; }
        if (!flow?.transactionRequest || flow.result) { reply(res, 404, { error:'Trade request unavailable.' }); return true; }
        const original = flow.transactionRequest;
        const input = await readBody(req);
        if (flows.get(trade[2]) !== flow || flow.result || flow.expiresAt <= now() || flow.transactionRequest !== original) {
          reply(res, 409, { error:'Trade request changed. Open the current review.' }); return true;
        }
        const encoded = String(input.transaction || '');
        let instructionDifference = null;
        let priorityFeeDetails = null;
        try {
          if (encoded.length > 4000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw tradeSignatureFailure('invalid-encoding');
          const raw = Buffer.from(encoded, 'base64');
          const signed = parseTransaction(raw);
          const unsigned = parseTransaction(Buffer.from(flow.transactionRequest.transaction, 'base64'));
          if(flow.transactionRequest.launchSigning!==undefined){
            try{verifyPhantomLaunchSignatures(unsigned,signed,flow.transactionRequest.publicKey,flow.transactionRequest.launchSigning);}
            catch(error){
              if(error.launchMessageInspection?.code==='priority-fee-too-high')priorityFeeDetails=error.launchMessageInspection;
              throw tradeSignatureFailure(Object.hasOwn(TRADE_SIGNATURE_ERRORS,error.code)?error.code:'other-signature-invalid');
            }
          }
          const claim=flow.transactionRequest.summary?.kind==='claim';
          if(claim){try{verifyPhantomClaimSignatures(unsigned,signed,flow.transactionRequest.publicKey);}
            catch(error){
              instructionDifference=tradeInstructionDifference(unsigned,signed);
              if(error.claimMessageInspection?.code==='priority-fee-too-high')priorityFeeDetails=error.claimMessageInspection;
              throw tradeSignatureFailure(Object.hasOwn(TRADE_SIGNATURE_ERRORS,error.code)?error.code:'other-signature-invalid');
            }}
          const inspection = claim||flow.transactionRequest.launchSigning!==undefined?{ok:true}:inspectPhantomTradeTransaction(unsigned, signed);
          if (!inspection.ok) {
            instructionDifference = tradeInstructionDifference(unsigned, signed);
            if (inspection.code === 'priority-fee-too-high') priorityFeeDetails = inspection;
            throw tradeSignatureFailure(inspection.code);
          }
          const message = serializedMessage(signed);
          const signature = payerSignature(signed, flow.transactionRequest.publicKey);
          if (!signature) throw tradeSignatureFailure('wallet-signature-missing');
          if (!nacl.sign.detached.verify(message, signature, bs58.decode(flow.transactionRequest.publicKey))) throw tradeSignatureFailure('wallet-signature-invalid');
          if (coSignatures(signed, flow.transactionRequest.publicKey).some(entry => !nacl.sign.detached.verify(message, entry.signature, entry.publicKey.toBytes()))) throw tradeSignatureFailure('other-signature-invalid');
          if (!claim && flow.transactionRequest.launchSigning===undefined && signed instanceof Transaction && !signed.verifySignatures()) throw tradeSignatureFailure('other-signature-invalid');
          flow.result = { transaction:bs58.encode(raw), publicKey:flow.transactionRequest.publicKey, blockhash:signed instanceof VersionedTransaction ? signed.message.recentBlockhash : signed.recentBlockhash, lastValidBlockHeight:flow.lastValidBlockHeight, source:'phantom-injected' };
        } catch (error) {
          const code = Object.hasOwn(TRADE_SIGNATURE_ERRORS, error?.code) ? error.code : 'invalid-encoding';
          console.warn(JSON.stringify({ event:'mobile-trade-signature-rejected', code, ...(instructionDifference ? { instructionDifference } : {}) }));
          const message = priorityFeeDetails
            ? `Phantom added a ${formatSolLamports(priorityFeeDetails.priorityFeeLamports)} SOL priority fee; the app limit is ${formatSolLamports(priorityFeeDetails.maxPriorityFeeLamports)} SOL. Nothing was submitted.`
            : flow.transactionRequest.summary?.kind==='claim'?TRADE_SIGNATURE_ERRORS[code].replaceAll('trade','claim'):TRADE_SIGNATURE_ERRORS[code];
          reply(res, 400, { code, error:message });
          return true;
        }
        reply(res, 200, { status:'complete' });
        return true;
      }
      if (match?.[1] === 'relay' && req.method === 'GET') {
        const flow = flows.get(match[2]);
        const provided = String(req.headers['x-mobile-wallet-token'] || '');
        if (!flow || !POLL_TOKEN.test(provided) || !timingSafeEqual(Buffer.from(provided), Buffer.from(flow.pollToken))) { reply(res, 404, { error: 'Wallet request unavailable.' }); return true; }
        reply(res, 200, flow.result ? { status: 'complete', result: flow.result } : { status: 'pending' });
        return true;
      }
      if (match?.[1] === 'callback' && req.method === 'GET') {
        const flow = flows.get(match[2]);
        if (flow && !url.searchParams.has('data') && !url.searchParams.has('errorCode')) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" });
          res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>richpad.fun · Phantom approval</title><meta property="og:title" content="richpad.fun"><link rel="icon" href="${appOrigin}/favicon.svg"><body style="font:16px system-ui;padding:2rem;background:#15121f;color:#fff"><h1>richpad.fun</h1><p>Approve this wallet request in Phantom, then return to the desktop tab.</p></body>`);
          return true;
        }
        let result = null;
        if (url.searchParams.has('errorCode')) {
          result = { errorCode: String(url.searchParams.get('errorCode') || '').slice(0, 80), errorMessage: String(url.searchParams.get('errorMessage') || '').slice(0, 200) };
        } else {
          const data = url.searchParams.get('data') || '';
          const nonce = url.searchParams.get('nonce') || '';
          const phantomPublicKey = url.searchParams.get('phantom_encryption_public_key') || '';
          if (data.length <= 6000 && B58.test(data) && nonce.length <= 64 && B58.test(nonce) && (!phantomPublicKey || phantomPublicKey.length <= 64 && B58.test(phantomPublicKey))) result = { data, nonce, phantom_encryption_public_key: phantomPublicKey };
        }
        const accepted = Boolean(flow && !flow.result && result);
        if (accepted) flow.result = result;
        const message = accepted ? 'Return to the richpad.fun desktop tab. You can close this page.' : 'This wallet request expired or could not be completed. Start again on the desktop.';
        if (accepted && !result.errorCode && !flow.signRequest && !flow.transactionRequest) {
          const nonce = randomBytes(18).toString('base64');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'` });
          res.end(connectedPage(match[2], nonce));
          return true;
        }
        res.writeHead(accepted ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
        res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phantom approval</title><body style="font:16px system-ui;padding:2rem;background:#15121f;color:#fff"><h1>Phantom approval received</h1><p>${message}</p></body>`);
        return true;
      }
      reply(res, 405, { error: 'Method not allowed.' });
      return true;
    },
  };
}
