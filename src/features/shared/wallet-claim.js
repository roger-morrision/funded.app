// Claims are paid for by the claimer's wallet. A claim is first sent unsigned; the app answers
// with the exact transaction(s) to approve. The wallet signs them and the same claim is sent
// again with the signatures; the app checks the wallet signed exactly what it prepared before
// adding its payout authority's signature.
export const WALLET_SIGNATURE_STATUS='awaiting-wallet-signature';
export const WALLET_CLAIM_PENDING='WALLET_CLAIM_PENDING';
export const needsWalletSignature=data=>data?.status===WALLET_SIGNATURE_STATUS
  &&(typeof data.transaction==='string'||Array.isArray(data.transactions)&&data.transactions.every(item=>typeof item==='string'));

// Wraps an API request: an answer asking for the wallet's approval is signed (by `signOne`)
// and the same request is repeated once with the signature(s).
export const walletPaying=(request,signOne)=>async(path,options={})=>{
  const waitForJob=async initialOptions=>{
    options.signal?.throwIfAborted();
    const controller=new AbortController(),cancel=()=>controller.abort(options.signal.reason);
    let stop;
    const stopped=new Promise((_,reject)=>{stop=()=>reject(controller.signal.reason);controller.signal.addEventListener('abort',stop,{once:true});});
    const timer=setTimeout(()=>controller.abort(Object.assign(new Error('Claim verification is still running. Check this same claim again shortly.'),{code:WALLET_CLAIM_PENDING})),120_000);
    const send=async requestOptions=>{
      controller.signal.throwIfAborted();
      return Promise.race([request(path,{...requestOptions,signal:controller.signal}),stopped]);
    };
    options.signal?.addEventListener('abort',cancel,{once:true});
    try{
      let result=await send(initialOptions);
      while(result?.data?.status==='verifying'&&result.data.retryable===true){
        await Promise.race([new Promise(resolve=>setTimeout(resolve,1000)),stopped]);
        // Poll the existing job without sending a signed approval a second time.
        result=await send(options);
      }
      return result;
    }finally{
      clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);controller.signal.removeEventListener('abort',stop);
    }
  };
  const result=await waitForJob(options);
  if(!needsWalletSignature(result?.data))return result;
  const signed=await signOne(result.data);
  return waitForJob({...options,body:{...(options.body||{}),...signed}});
};


const boundedClaimSymbol=value=>typeof value==='string'&&value.length<=16&&value.trim()&&!/[\x00-\x1f<>]/.test(value)?value.trim():null;
function claimTokenSymbol(appState,data){
  if(typeof data.mint!=='string'||!data.mint)return null;
  const supplied=boundedClaimSymbol(data.tokenSymbol);if(supplied)return supplied;
  const launch=appState.verifiedLaunchPolicyForMint?.(data.mint)
    ||(Array.isArray(appState.verifiedLaunchPolicies)?appState.verifiedLaunchPolicies.find(row=>row.mint===data.mint):null);
  return launch?.mint===data.mint&&launch.onchainVerified===true&&typeof appState.EXPLORE_CLUSTER==='string'
    &&launch.cluster===appState.EXPLORE_CLUSTER?boundedClaimSymbol(launch.symbol):null;
}

// Signs prepared claims, all in one wallet approval when the wallet can sign several at once.
// A fresh blockhash is set first so a claim prepared a while ago is still valid when sent.
export function walletClaimSigner(appState,session){
  return async preparedList=>{
    appState.assertWalletSessionCurrent(session);
    const provider=session.provider;
    if(typeof provider?.signTransaction!=='function'&&typeof provider?.signAllTransactions!=='function')
      throw new Error('This wallet cannot approve claims. Connect a wallet that can sign transactions.');
    const {Transaction}=await appState.getSolana();
    const transactions=preparedList.flatMap(data=>{
      const encodedList=typeof data.transaction==='string'?[data.transaction]:data.transactions;
      const tokenSymbol=claimTokenSymbol(appState,data);
      return encodedList.map(encoded=>{
        const transaction=Transaction.from(appState.base64ToBytes(encoded));
        transaction.fundedClaimSummary={kind:'claim',...(data.mint?{mint:data.mint}:{}),...(tokenSymbol?{tokenSymbol}:{}),
          ...(encodedList.length===1&&data.amountLamports!==undefined?{amountLamports:String(data.amountLamports)}:{}),
          ...(data.recipient?{recipient:data.recipient}:{})};
        return transaction;
      });
    });
    try{
      const {blockhash}=await (await appState.getTradePreviewConnection()).getLatestBlockhash('confirmed');
      if(blockhash)for(const transaction of transactions)transaction.recentBlockhash=blockhash;
    }catch{/* The prepared blockhash is still used. */}
    let signed;
    if(transactions.length>1&&typeof provider.signAllTransactions==='function')signed=await provider.signAllTransactions(transactions);
    else{signed=[];for(const transaction of transactions)signed.push(await provider.signTransaction(transaction));}
    appState.assertWalletSessionCurrent(session);
    if(!Array.isArray(signed)||signed.length!==transactions.length)throw new Error('The wallet returned an incomplete approval.');
    const encoded=signed.map(transaction=>appState.bytesToBase64(transaction.serialize({requireAllSignatures:false,verifySignatures:false})));
    let index=0;
    return preparedList.map(data=>typeof data.transaction==='string'?{walletSignedTransaction:encoded[index++]}
      :{walletSignedTransactions:data.transactions.map(()=>encoded[index++])});
  };
}

// One claim on its own: its request asks the wallet for approval when needed.
export const walletPayingRequest=(appState,session,request=(...args)=>appState.apiRequest(...args))=>{
  const sign=walletClaimSigner(appState,session);
  return walletPaying(request,async data=>(await sign([data]))[0]);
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
