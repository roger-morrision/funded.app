import {restoreTradeApproval,retainTradeApproval} from './trade-claim-approval.js';
import bs58 from 'bs58';
import {assetAmountGroups,lamportsToSol} from './claim-all-loop.js';
const standardApprovals=new WeakMap();
function restoreStandardApproval(entry,app,Transaction){
  const {data,message}=entry;
  if(data.source!=='standard-v3-claim')return;
  const storage=app.standardClaimApprovalStorage??globalThis.localStorage;
  if(!storage)throw new Error('The wallet approval cannot be saved safely.');
  const key='funded.standard-claim.v1:'+data.wallet+':'+data.custodyPreparationId;
  const prior=storage.getItem(key);
  entry.standardOutbox={key,storage,Transaction,app};
  if(prior===null){
    const probe=key+':check';storage.setItem(probe,'ok');
    if(storage.getItem(probe)!=='ok')throw new Error('The wallet approval cannot be saved safely.');
    storage.removeItem(probe);return;
  }
  const tx=Transaction.from(app.base64ToBytes(prior)),bytes=tx.serializeMessage();
  if(bytes.length!==message.length||bytes.some((v,n)=>v!==message[n])||!tx.signatures[0]?.signature
    ||tx.signatures.slice(1).some(item=>item.signature)||!tx.verifySignatures(false))
    throw new Error('The saved wallet approval differs from this claim.');
  entry.retained=prior;
}
function retainStandardApproval(entry,encoded){
  if(!entry.standardOutbox)return;
  const {key,storage}=entry.standardOutbox,prior=storage.getItem(key);
  if(prior!==null&&prior!==encoded)throw new Error('Another wallet approval already exists for this claim.');
  if(prior===null)storage.setItem(key,encoded);
  if(storage.getItem(key)!==encoded)throw new Error('The wallet approval could not be retained.');
}
function completeStandardApproval(data,result){
  const saved=standardApprovals.get(data);
  if(!saved||result?.status!=='finalized'||result.balanceDeltaVerified!==true||result.custodyPreparationId!==data.custodyPreparationId
    ||result.mint!==data.mint||result.recipient!==data.wallet||result.collectionSignature!==data.collectionSignature)return;
  const {key,storage,Transaction,app}=saved;
  try{
    const encoded=storage.getItem(key);
    if(encoded&&bs58.encode(Transaction.from(app.base64ToBytes(encoded)).signature)===result.signature&&storage.getItem(key)===encoded)
      storage.removeItem(key);
  }catch{/* Storage failure cannot invalidate a verified native receipt. */}
}
// Claims are paid for by the claimer's wallet. A claim is first sent unsigned; the app answers
// with the exact transaction(s) to approve. The wallet signs them and the same claim is sent
// again with the signatures; the app checks the wallet signed exactly what it prepared before
// adding its payout authority's signature.
export const WALLET_SIGNATURE_STATUS='awaiting-wallet-signature';
export const WALLET_CLAIM_PENDING='WALLET_CLAIM_PENDING';
export const UNUSABLE_X_WALLET_APPROVAL_MESSAGE='Saved approval needs review. The saved wallet approval is not currently valid for submission. The original is retained, and authority signing has not started. A new approval requires separate authorization; no new approval has been requested.';
export const unusableXWalletApproval=(value,{mint,wallet})=>Boolean(value?.originalOnly===true
  &&['X_WALLET_ORIGINAL_PENDING','X_WALLET_CLAIM_PENDING'].includes(value.code)
  &&(value.status===undefined||value.status==='verification-pending'||[409,503].includes(value.status))
  &&typeof mint==='string'&&mint&&value.mint===mint&&typeof wallet==='string'&&wallet&&value.wallet===wallet
  &&value.blockingOriginalStatus==='wallet-approval-unusable'&&value.retryable===false
  &&value.walletSignatureRetained===true&&value.authoritySigningStarted===false);
export const needsWalletSignature=data=>data?.status===WALLET_SIGNATURE_STATUS
  &&(typeof data.transaction==='string'||Array.isArray(data.transactions)&&data.transactions.every(item=>typeof item==='string')
    ||data.pairedClaimOriginal===true&&Array.isArray(data.transactions)&&data.transactions.length>0&&data.transactions.every(item=>typeof item?.transactionBase64==='string'));

// Wraps an API request: an answer asking for the wallet's approval is signed (by `signOne`)
// and the same request is repeated once with the signature(s).
export const walletPaying=(request,signOne)=>async(path,{assertWalletCurrent,onClaimProgress,...options}={})=>{
  const match=path.match(/^\/api\/tokens\/([^/]+)\/v3-x-claim(?:-batch\/execute|\/[^/]+\/execute)$/),xClaim=Boolean(match);
  const batch=xClaim&&path.endsWith('/v3-x-claim-batch/execute');
  const statusPath=batch?path.replace(/\/execute$/,'/status'):path;
  const pollOptions=xClaim?{...options,body:{...(options.body||{})}}:options;
  if(xClaim)for(const key of ['walletSignedTransaction','walletSignedTransactions','walletApprovalId'])delete pollOptions.body[key];
  let approvals=0,phased=false,scope=null,lastPhase=-1,ownerAttempted=false,lastKnownFees=null,lastFeeCoverage='partial-lower-bound',lastFeeScopeHash=null;
  const seen=new Set(),counts=new Map(),phases=['automation','vault','funding','reserve','cycle','payout'];
  const assertCurrent=()=>{options.signal?.throwIfAborted();assertWalletCurrent?.();};
  const report=async(stage,phase)=>{
    if(!batch||typeof onClaimProgress!=='function')return;
    const publicKey=value=>typeof value==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
    const mint=decodeURIComponent(match[1]),wallet=scope?.wallet??options.body?.expectedReceivingWallet;
    const event={stage,...(publicKey(mint)?{mint}:{}),...(publicKey(wallet)?{wallet}:{}),...(phase?{phase}:{})};
    assertCurrent();await onClaimProgress(event);assertCurrent();
  };
  const pending=(message,cause,code='X_WALLET_CLAIM_PENDING')=>Object.assign(new Error(message+(lastKnownFees===null?'':` Known verified receiving-wallet network fees${lastFeeCoverage==='partial-lower-bound'?' (partial lower bound)':''}: ${lamportsToSol(lastKnownFees)} SOL. The remaining cost and payment outcome need verification.`),{cause}),{code,originalOnly:true,knownUserNetworkFeesLamports:lastKnownFees,userFeeCoverage:lastFeeCoverage});
  const validatePhase=data=>{
    const number=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value)?BigInt(value):null;
    const quoted=number(data.quotedNetworkFeeLamports),maximum=number(data.maximumNetworkFeeLamports),priority=number(data.maximumPriorityFeeLamports),rent=number(data.authorityAccountRentLamports),order=phases.indexOf(data.phase);
    if(!xClaim||data.mode!=='x-recipient-wallet-v1'||!/^[a-f0-9]{64}$/.test(data.walletApprovalId)||data.mint!==decodeURIComponent(match[1])
      ||typeof data.wallet!=='string'||!data.wallet||data.recipient!==data.wallet||data.feePayer!==data.wallet||typeof data.accountRentPayer!=='string'||data.accountRentPayer===data.wallet
      ||quoted===null||maximum===null||priority===null||rent===null||quoted<10000n||quoted>maximum||maximum>5010000n||priority>5000000n||number(data.maximumWalletDebitLamports)!==maximum
      ||order<0||order<lastPhase||seen.has(data.walletApprovalId)||approvals>=8||(counts.get(data.phase)||0)>=(['funding','payout'].includes(data.phase)?3:1)
      ||batch&&options.body?.expectedReceivingWallet!==undefined&&options.body.expectedReceivingWallet!==data.wallet
      ||scope&&(scope.wallet!==data.wallet||scope.mint!==data.mint))
      throw pending('This X approval changed or already has an original. Check the existing claim before approving again.');
    if(number(data.knownUserNetworkFeesLamports)!==null){lastKnownFees=data.knownUserNetworkFeesLamports;lastFeeCoverage=data.feeSummaryScope==='captured-outer-claim'&&/^[a-f0-9]{64}$/.test(data.outerClaimFeeScopeHash||'')&&data.userFeeCoverage==='complete-retained-originals'?'complete-retained-originals':'partial-lower-bound';lastFeeScopeHash=lastFeeCoverage==='complete-retained-originals'?data.outerClaimFeeScopeHash:null;}
    phased=true;scope||={wallet:data.wallet,mint:data.mint};lastPhase=order;counts.set(data.phase,(counts.get(data.phase)||0)+1);seen.add(data.walletApprovalId);
  };
  const waitForJob=async (initialOptions,phase)=>{
    options.signal?.throwIfAborted();
    const statusBody=batch?{expectedReceivingWallet:initialOptions.body?.expectedReceivingWallet,
      ...(initialOptions.body?.walletApprovalId!==undefined?{walletApprovalId:initialOptions.body.walletApprovalId}:{})}:null;
    const statusOptions=batch?{...pollOptions,body:statusBody}:pollOptions;
    const controller=new AbortController(),cancel=()=>controller.abort(options.signal.reason);
    let stop;
    const stopped=new Promise((_,reject)=>{stop=()=>reject(controller.signal.reason);controller.signal.addEventListener('abort',stop,{once:true});});
    const timer=setTimeout(()=>controller.abort(Object.assign(new Error('Claim verification is still running. Check this same claim again shortly.'),{code:WALLET_CLAIM_PENDING})),120_000);
    const send=async (requestPath,requestOptions)=>{
      controller.signal.throwIfAborted();
      // The X caller supplies a local guard for each poll and signed relay.
      assertWalletCurrent?.();
      const result=await Promise.race([request(requestPath,{...requestOptions,signal:controller.signal}),stopped]);
      assertWalletCurrent?.();
      return result;
    };
    options.signal?.addEventListener('abort',cancel,{once:true});
    let pollTimer;
    try{
      let result=await send(path,initialOptions);
      if(result?.data?.status==='verifying'&&result.data.retryable===true)
        await Promise.race([report('verifying',phase),stopped]);
      while(result?.data?.status==='verifying'&&result.data.retryable===true){
        await Promise.race([new Promise(resolve=>{pollTimer=setTimeout(resolve,1000);}),stopped]);
        // Poll the existing job without sending a signed approval a second time.
        result=await send(statusPath,statusOptions);
      }
      return result;
    }finally{
      clearTimeout(timer);clearTimeout(pollTimer);options.signal?.removeEventListener('abort',cancel);controller.signal.removeEventListener('abort',stop);
    }
  };
  // A signed X original often lands seconds after the request's own wait ends. The app keeps that
  // exact original, so the same claim is checked again (never re-signed) until it moves on.
  // Any temporary answer counts: an RPC rate limit, a slow proof, a gateway error, this page's own
  // wait limit or a dropped connection. Only a definite refusal stops the re-check.
  const transientStatuses=[409,425,429,500,502,503,504];
  const originalStillFinalizing=error=>!options.signal?.aborted&&error?.retryable!==false
    &&!unusableXWalletApproval(error,{mint:decodeURIComponent(match[1]),wallet:scope?.wallet||error?.wallet})
    &&(transientStatuses.includes(error?.status)||['X_WALLET_ORIGINAL_PENDING','X_WALLET_CLAIM_PENDING',WALLET_CLAIM_PENDING].includes(error?.code)
      ||error?.name==='TypeError'||error?.name==='TimeoutError');
  const resumeSignedOriginal=async(phase,first)=>{
    let last=first;
    for(let attempt=0;attempt<24;attempt++){
      await new Promise((resolve,reject)=>{const t=setTimeout(resolve,5000);options.signal?.addEventListener('abort',()=>{clearTimeout(t);reject(options.signal.reason);},{once:true});});
      assertCurrent();
      try{return await waitForJob(pollOptions,phase);}catch(error){if(!originalStillFinalizing(error))throw error;last=error;}
    }
    throw last;
  };
  try{
    await report('preparing');
    let result=await waitForJob(options);
    while(needsWalletSignature(result?.data)){
      const data=result.data,isPhase=data.mode==='x-recipient-wallet-v1';
      if(isPhase)validatePhase(data);
      else if(phased)throw pending('The X approval protocol changed. Check the existing original claim before continuing.');
      else if(approvals)return result;
      const phase=isPhase?data.phase:undefined,approvalId=isPhase?data.walletApprovalId:undefined;
      await report('awaiting-wallet',phase);
      assertCurrent();
      let signed;ownerAttempted=true;
      try{signed=await signOne(data);}catch(error){if(xClaim)throw pending('Wallet approval stopped. Earlier X transactions may have finalized; check this same claim and its original receipts before continuing.',error,'X_WALLET_APPROVAL_STOPPED');throw error;}
      approvals++;
      await report('wallet-signed',phase);
      try{result=await waitForJob({...pollOptions,body:{...(pollOptions.body||{}),...signed,...(approvalId?{walletApprovalId:approvalId}:{})}},phase);}
      catch(error){if(!xClaim||!originalStillFinalizing(error))throw error;result=await resumeSignedOriginal(phase,error);}
      completeStandardApproval(data,result?.data);
      if(!xClaim)return result;
    }
    return result;
  }catch(error){
    if(xClaim&&unusableXWalletApproval(error,{mint:decodeURIComponent(match[1]),wallet:scope?.wallet||error.wallet})&&lastKnownFees!==null)
      Object.assign(error,{knownUserNetworkFeesLamports:lastKnownFees,userFeeCoverage:lastFeeCoverage,
        ...(lastFeeScopeHash?{feeSummaryScope:'captured-outer-claim',outerClaimFeeScopeHash:lastFeeScopeHash}:{})});
    if(xClaim&&ownerAttempted&&!['X_WALLET_CLAIM_PENDING','X_WALLET_APPROVAL_STOPPED'].includes(error.code)
      &&!unusableXWalletApproval(error,{mint:decodeURIComponent(match[1]),wallet:scope?.wallet||error.wallet}))
      throw pending('This X transaction may still finalize. Check the same claim and its original receipts before approving anything else.',error);
    throw error;
  }
};


const boundedClaimSymbol=value=>typeof value==='string'&&value.length<=16&&value.trim()&&!/[\x00-\x1f<>]/.test(value)?value.trim():null;
const xPhaseLabels={automation:'Prepare payout destinations',vault:'Prepare reward vault',funding:'Fund X rewards',reserve:'Prepare reward reserve',cycle:'Prepare X payment',payout:'Receive X reward'};
function xFeeDetails(data){
  const integer=v=>typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v),label=xPhaseLabels[data.phase];
  if(data.mode!=='x-recipient-wallet-v1'||!label||![data.quotedNetworkFeeLamports,data.maximumNetworkFeeLamports,data.maximumPriorityFeeLamports,data.authorityAccountRentLamports].every(integer)
    ||BigInt(data.quotedNetworkFeeLamports)>BigInt(data.maximumNetworkFeeLamports)||BigInt(data.maximumNetworkFeeLamports)>5010000n||BigInt(data.maximumPriorityFeeLamports)>5000000n)
    throw Object.assign(new Error('The exact X network-fee quote is unavailable. Check the existing claim before approving.'),{code:'X_WALLET_CLAIM_PENDING'});
  const gross=integer(data.outerClaimGrossRewardLamports)?data.outerClaimGrossRewardLamports:integer(data.grossRewardLamports)?data.grossRewardLamports:integer(data.plannedRewardLamports)?data.plannedRewardLamports:null,known=integer(data.knownUserNetworkFeesLamports)?data.knownUserNetworkFeesLamports:null;
  return{label,quote:lamportsToSol(data.quotedNetworkFeeLamports)+' SOL',maximum:lamportsToSol(data.maximumNetworkFeeLamports)+' SOL',rent:lamportsToSol(data.authorityAccountRentLamports)+' SOL',
    gross:gross===null?null:lamportsToSol(gross)+' SOL',planned:data.fundingVerified===false,known:known===null?null:lamportsToSol(known)+' SOL',
    fullFeeScope:data.feeSummaryScope==='captured-outer-claim'&&data.userFeeCoverage==='complete-retained-originals',costWarning:gross!==null&&known!==null&&BigInt(known)+BigInt(data.quotedNetworkFeeLamports)>=BigInt(gross)};
}
export function renderXWalletFeeApproval(document,data){
  const details=xFeeDetails(data),bar=document?.querySelector?.('#x-claim-all-bar');if(!bar)return null;
  let view=document.querySelector('#x-claim-wallet-fee-status');if(!view){view=document.createElement('div');view.id='x-claim-wallet-fee-status';view.className='transaction-progress';view.setAttribute('role','status');view.setAttribute('aria-live','polite');bar.append(view);}
  view.replaceChildren();const label=document.createElement('strong');label.textContent=details.label;view.append(label);
  const line=(text,amount,suffix='',gross=false)=>{const span=document.createElement('span'),value=assetAmountGroups(document,[amount]);span.style.color='var(--fv-text)';value.style.color=gross?'var(--reward-accent, var(--calm-headline))':'var(--fv-text)';for(const child of value.children)child.style.color='inherit';if(gross)value.dataset.xWalletGross='';span.append(document.createTextNode(text),value,document.createTextNode(suffix));view.append(span);};
  if(details.gross)line(details.planned?'Planned gross reward: ':'Reward is gross: ',details.gross,' before your network fees.',true);
  if(details.known!==null)line(details.fullFeeScope?'Your verified network fees across this claim: ':'Known user-paid fees (partial lower bound): ',details.known);else{const unknown=document.createElement('span');unknown.textContent='Earlier user-paid fees are unavailable; they are not assumed to be zero.';view.append(unknown);}
  line('Your quoted network fee: ',details.quote);line('Maximum including optional wallet priority: ',details.maximum);line('App-funded account rent: ',details.rent);
  if(details.costWarning){const warning=document.createElement('strong');warning.textContent='Known fees plus this quoted phase meet or exceed the gross reward, before any remaining fees or optional priority. Review the cost before approving.';view.append(warning);}
  const pending=document.createElement('span');pending.textContent='Whole-claim net is unknown while required phases remain. Further approvals and fees may be needed; optional priority can increase each fee up to the displayed maximum. Approval requested; payment is not yet verified. Optional receipt-rent cleanup is separate.';view.append(pending);return view;
}
function claimTokenSymbol(appState,data){
  if(typeof data.mint!=='string'||!data.mint)return null;
  const supplied=boundedClaimSymbol(data.tokenSymbol);if(supplied)return supplied;
  const launch=appState.verifiedLaunchPolicyForMint?.(data.mint)
    ||(Array.isArray(appState.verifiedLaunchPolicies)?appState.verifiedLaunchPolicies.find(row=>row.mint===data.mint):null);
  return launch?.mint===data.mint&&launch.onchainVerified===true&&typeof appState.EXPLORE_CLUSTER==='string'
    &&launch.cluster===appState.EXPLORE_CLUSTER?boundedClaimSymbol(launch.symbol):null;
}

// Signs prepared claims, all in one wallet approval when the wallet can sign several at once.
// Paired and custody originals keep the exact lifetime from the server.
export function walletClaimSigner(appState,session,{onApprovalRequested=()=>{}}={}){
  return async preparedList=>{
    appState.assertWalletSessionCurrent(session);
    for(const data of preparedList)if(data.mode==='x-recipient-wallet-v1'){
      if(data.wallet!==session.address||data.recipient!==session.address||data.feePayer!==session.address)throw Object.assign(new Error('The X approval is bound to another receiving wallet.'),{code:'X_WALLET_CLAIM_PENDING'});
      const fee=xFeeDetails(data);renderXWalletFeeApproval(appState.document||globalThis.document,data);
      appState.showToast?.(`${fee.label}. Your network-fee quote: ${fee.quote}; maximum with optional wallet priority: ${fee.maximum}. App-funded account rent: ${fee.rent}. Payment remains unverified.`);
    }
    const provider=session.provider;
    if(typeof provider?.signTransaction!=='function'&&typeof provider?.signAllTransactions!=='function')
      throw new Error('This wallet cannot approve claims. Connect a wallet that can sign transactions.');
    const {Transaction}=await appState.getSolana();
    appState.assertWalletSessionCurrent(session);
    const entries=[];
    const pairedError=message=>Object.assign(new Error(message),{code:'PAIRED_CLAIM_ORIGINAL_PENDING',originalOnly:true});
    const bytesEqual=(a,b)=>a.length===b.length&&a.every((v,n)=>v===b[n]);
    preparedList.forEach(data=>{
      const paired=data.pairedClaimOriginal===true,custody=Object.hasOwn(data,'custodyMessageHash')||Object.hasOwn(data,'custodyPreparationId');
      if(custody&&(paired||appState.EXPLORE_CLUSTER!=='devnet'||data.cluster!=='devnet'||typeof data.transaction!=='string'
        ||data.wallet!==session.address||data.recipient!==session.address||!/^[a-f0-9]{64}$/.test(data.custodyMessageHash)
        ||!/^[a-f0-9]{64}$/.test(data.custodyPreparationId)||!Number.isSafeInteger(data.lastValidBlockHeight)||data.lastValidBlockHeight<1))
        throw new Error('This claim no longer matches the signed-in wallet.');
      if(paired&&(appState.EXPLORE_CLUSTER!=='devnet'||data.cluster!=='devnet'||data.wallet!==session.address||data.mode==='x-recipient-wallet-v1'
        ||!Array.isArray(data.transactions)||data.transactions.length<1||data.transactions.length>3||typeof data.generationId!=='string'||!/^[a-zA-Z0-9_-]{1,96}$/.test(data.generationId)
        ||typeof data.mint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(data.mint)))throw pairedError('This pair-token approval is unavailable for this wallet.');
      const descriptors=paired?data.transactions:null,encodedList=paired?descriptors.map(item=>item.transactionBase64):typeof data.transaction==='string'?[data.transaction]:data.transactions;
      const tokenSymbol=claimTokenSymbol(appState,data);
      const ids=new Set();
      encodedList.forEach((encoded,n)=>{
        const transaction=Transaction.from(appState.base64ToBytes(encoded));
        const entry={transaction,data,paired,encoded,custody};entries.push(entry);
        if(custody){
          if(String(transaction.feePayer)!==session.address||transaction.signatures.length!==2||transaction.signatures.some(item=>item.signature))
            throw new Error('The claim payer or signing order changed.');
          entry.message=Uint8Array.from(transaction.serializeMessage());
        }
        if(paired){
          const descriptor=descriptors[n];
          if(descriptor.pairedClaimOriginal!==true||descriptor.phase!=='funding'||!/^[a-f0-9]{64}$/.test(descriptor.intentId)||ids.has(descriptor.intentId)
            ||typeof descriptor.blockhash!=='string'||transaction.recentBlockhash!==descriptor.blockhash||!Number.isSafeInteger(descriptor.lastValidBlockHeight)||descriptor.lastValidBlockHeight<=0
            ||String(transaction.feePayer)!==session.address||transaction.signatures.some(item=>item.signature))throw pairedError('The saved pair-token approval changed. Check this same claim again.');
          ids.add(descriptor.intentId);entry.descriptor=descriptor;entry.message=Uint8Array.from(transaction.serializeMessage());
          const storage=appState.pairedClaimApprovalStorage??globalThis.localStorage;
          if(!storage||!['getItem','setItem','removeItem'].every(method=>typeof storage[method]==='function'))throw pairedError('This wallet approval cannot be saved safely. Check this claim again later.');
          entry.storage=storage;entry.key=`funded.paired-claim.approval.v1:${session.address}:${data.generationId}:${descriptor.intentId}`;
          entry.identity={version:1,wallet:session.address,generationId:data.generationId,mint:data.mint,intentId:descriptor.intentId,phase:descriptor.phase,
            blockhash:descriptor.blockhash,lastValidBlockHeight:descriptor.lastValidBlockHeight,unsignedTransactionBase64:encoded};
          const retained=storage.getItem(entry.key);
          if(retained!==null){
            const saved=JSON.parse(retained),{transactionBase64,...identity}=saved;
            if(JSON.stringify(identity)!==JSON.stringify(entry.identity)||typeof transactionBase64!=='string')throw pairedError('This saved pair-token approval needs review. No new approval was requested.');
            const original=Transaction.from(appState.base64ToBytes(transactionBase64));
            if(!bytesEqual(Uint8Array.from(original.serializeMessage()),entry.message)||!original.signatures.find(item=>String(item.publicKey)===session.address)?.signature||!original.verifySignatures(false))throw pairedError('This saved pair-token approval needs review. No new approval was requested.');
            entry.retained=transactionBase64;
          }else{
            const probe=`funded.paired-claim.approval.v1:storage-check:${session.address}`;
            storage.setItem(probe,'available');if(storage.getItem(probe)!=='available')throw pairedError('This wallet approval cannot be saved safely.');storage.removeItem(probe);
          }
        }
        if(data.mode==='x-recipient-wallet-v1'&&String(transaction.feePayer)!==session.address)throw Object.assign(new Error('The exact X transaction has another network-fee payer.'),{code:'X_WALLET_CLAIM_PENDING'});
        transaction.fundedClaimSummary={kind:'claim',...(data.mint?{mint:data.mint}:{}),...(tokenSymbol?{tokenSymbol}:{}),
          ...(encodedList.length===1&&data.amountLamports!==undefined?{amountLamports:String(data.amountLamports)}:{}),
          ...(data.recipient?{recipient:data.recipient}:{}),...(data.mode==='x-recipient-wallet-v1'?{mode:data.mode,phase:data.phase,walletApprovalId:data.walletApprovalId,
            quotedNetworkFeeLamports:data.quotedNetworkFeeLamports,maximumNetworkFeeLamports:data.maximumNetworkFeeLamports,authorityAccountRentLamports:data.authorityAccountRentLamports,accountRentPayer:data.accountRentPayer}:{} )};
      });
    });
    try{
      // An X approval the app already co-signed keeps its blockhash: changing it would void that signature.
      const refreshable=entry=>!entry.paired&&!entry.custody&&!(entry.data.mode==='x-recipient-wallet-v1'&&entry.data.authorityPresigned===true);
      if(entries.some(refreshable)){
        const {blockhash}=await (await appState.getTradePreviewConnection()).getLatestBlockhash('confirmed');
        if(blockhash)for(const entry of entries)if(refreshable(entry))entry.transaction.recentBlockhash=blockhash;
      }
    }catch{/* The prepared blockhash is still used. */}
    if(entries.some(entry=>entry.custody)){
      const connection=await appState.getTradePreviewConnection();
      for(const entry of entries.filter(item=>item.custody)){
        const digest=await globalThis.crypto.subtle.digest('SHA-256',entry.message);
        const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
        if(hash!==entry.data.custodyMessageHash)throw new Error('The prepared claim changed.');
        await restoreTradeApproval(entry,appState,connection,Transaction);
        restoreStandardApproval(entry,appState,Transaction);
        if(entry.standardOutbox)standardApprovals.set(entry.data,entry.standardOutbox);
        const [height,valid]=await Promise.all([connection.getBlockHeight('confirmed'),connection.isBlockhashValid(entry.transaction.recentBlockhash,{commitment:'confirmed'})]);
        if(!Number.isSafeInteger(height)||height<0||height>entry.data.lastValidBlockHeight||valid?.value!==true)
          throw new Error('This claim approval expired. Check the existing claim before continuing.');
      }
    }
    if(entries.some(entry=>entry.paired)){
      const connection=await appState.getTradePreviewConnection();
      for(const entry of entries.filter(item=>item.paired)){
        const [height,valid]=await Promise.all([connection.getBlockHeight('confirmed'),connection.isBlockhashValid(entry.descriptor.blockhash,{commitment:'confirmed'})]);
        if(!Number.isSafeInteger(height)||height<0||height>entry.descriptor.lastValidBlockHeight||valid?.value!==true)throw pairedError('This pair-token approval expired. Check the existing claim before continuing.');
      }
    }
    const retain=(entry,transaction)=>{
      if(entry.custody){
        const encoded=appState.bytesToBase64(transaction.serialize({requireAllSignatures:false,verifySignatures:false}));
        const original=Transaction.from(appState.base64ToBytes(encoded));
        if(!bytesEqual(Uint8Array.from(original.serializeMessage()),entry.message)||!original.signatures[0]?.signature
          ||original.signatures.slice(1).some(item=>item.signature)||!original.verifySignatures(false))
          throw new Error('The wallet changed the approved claim. The claim was not submitted.');
        retainStandardApproval(entry,encoded);
        retainTradeApproval(entry,encoded);entry.retained=encoded;return;
      }
      if(!entry.paired)return;
      const encoded=appState.bytesToBase64(transaction.serialize({requireAllSignatures:false,verifySignatures:false})),original=Transaction.from(appState.base64ToBytes(encoded));
      if(!bytesEqual(Uint8Array.from(original.serializeMessage()),entry.message)||!original.signatures.find(item=>String(item.publicKey)===session.address)?.signature
        ||original.signatures.some(item=>item.signature&&String(item.publicKey)!==session.address)||!original.verifySignatures(false))throw pairedError('The wallet changed this pair-token approval. The claim was not submitted.');
      const value=JSON.stringify({...entry.identity,transactionBase64:encoded}),prior=entry.storage.getItem(entry.key);
      if(prior!==null&&prior!==value)throw pairedError('A different approval is already saved for this claim. Check the existing original.');
      if(prior===null)entry.storage.setItem(entry.key,value);
      if(entry.storage.getItem(entry.key)!==value)throw pairedError('The wallet approval could not be saved. The claim was not submitted.');entry.retained=encoded;
    };
    const approve=async(prompt,retainResult=()=>{})=>{
      appState.assertWalletSessionCurrent(session);
      await onApprovalRequested();
      appState.assertWalletSessionCurrent(session);
      const result=await prompt();
      // Keep returned paired bytes before observing a wallet switch or relay.
      retainResult(result);
      appState.assertWalletSessionCurrent(session);
      return result;
    };
    const pending=entries.filter(entry=>!entry.retained);let signed;
    if((pending.length>1||pending.length===1&&pending[0].paired&&typeof provider.signTransaction!=='function')&&typeof provider.signAllTransactions==='function'){
      signed=await approve(()=>provider.signAllTransactions(pending.map(entry=>entry.transaction)),result=>{
        if(!Array.isArray(result)||result.length!==pending.length)throw new Error('The wallet returned an incomplete approval.');result.forEach((transaction,n)=>retain(pending[n],transaction));
      });
    }else{
      signed=[];
      for(const entry of pending)signed.push(await approve(()=>provider.signTransaction(entry.transaction),result=>retain(entry,result)));
    }
    appState.assertWalletSessionCurrent(session);
    if(!Array.isArray(signed)||signed.length!==pending.length)throw new Error('The wallet returned an incomplete approval.');
    let signedIndex=0;const encoded=entries.map(entry=>{
      const returned=pending.includes(entry)?signed[signedIndex++]:null;
      return entry.retained||appState.bytesToBase64(returned.serialize({requireAllSignatures:false,verifySignatures:false}));
    });
    let index=0;
    return preparedList.map(data=>data.pairedClaimOriginal===true?{generationId:data.generationId,...(data.intentId?{intentId:data.intentId}:{}),pairedClaimIntentIds:data.claimIntentIds||data.transactions.map(item=>item.intentId),approvedTransactions:data.transactions.map(item=>({intentId:item.intentId,phase:item.phase,transactionBase64:encoded[index++]}))}
      :typeof data.transaction==='string'?{walletSignedTransaction:encoded[index++]}
      :{walletSignedTransactions:data.transactions.map(()=>encoded[index++])});
  };
}

// One claim on its own: its request asks the wallet for approval when needed.
export const walletPayingRequest=(appState,session,request=(...args)=>appState.apiRequest(...args),{onApprovalRequested,onApprovalSigned=()=>{}}={})=>{
  const sign=walletClaimSigner(appState,session,{onApprovalRequested});
  const submit=walletPaying(request,async data=>{const signed=await sign([data]);onApprovalSigned();return signed[0];});
  return async(...args)=>{
    const result=await submit(...args),data=result?.data;
    if(data?.source==='standard-v3-claim'&&data.status==='finalized'&&data.wallet===session.address&&data.recipient===session.address
      &&data.balanceDeltaVerified===true&&/^[a-f0-9]{64}$/.test(data.custodyPreparationId)){
      try{
        const storage=appState.standardClaimApprovalStorage??globalThis.localStorage;
        const key='funded.standard-claim.v1:'+session.address+':'+data.custodyPreparationId;
        if(storage?.getItem(key)){
          const {Transaction}=await appState.getSolana();
          standardApprovals.set(data,{key,storage,Transaction,app:appState});
          completeStandardApproval(data,data);
        }
      }catch{/* Keep the saved partial on an unreadable browser store. */}
    }
    return result;
  };
};

// Runs several claims at once and asks the wallet once for every transaction they need.
// `loaders` is how many claim lists will join before the approval can be asked for; each
// list joins with its number of claims, and every claim either asks or finishes.
export function createClaimTogether(sign,loaders=1){
  let waiting=loaders;
  const queue=[];
  const flush=()=>{
    if(waiting>0||!queue.length)return;
    const items=queue.splice(0);
    Promise.resolve().then(()=>sign(items.map(item=>item.data))).then(
      results=>items.forEach((item,index)=>item.resolve(results[index])),
      error=>items.forEach(item=>item.reject(error)));
  };
  const settle=()=>{waiting--;flush();};
  return {
    join(count){waiting+=count;settle();},
    task(){
      let counted=true;
      const release=()=>{if(counted){counted=false;settle();}};
      return {done:release,wrap:request=>walletPaying(request,data=>new Promise((resolve,reject)=>{
        queue.push({data,resolve,reject});if(counted)release();else flush();}))};
    },
  };
}
