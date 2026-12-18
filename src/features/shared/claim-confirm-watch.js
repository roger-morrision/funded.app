// Manual claims are sent the moment the wallet approves them, and usually land on Solana
// within a second or two. The server still waits for finality and checks its proof before
// it answers, so the page watches the approved transactions itself and reports them paid
// as soon as Solana confirms every one without error. The server's answer still follows.
const lamportsOf=data=>{
  const integer=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value);
  if(integer(data?.amountLamports))return BigInt(data.amountLamports);
  if(data?.asset==='SOL'&&data.quoteDecimals===9&&integer(data.amountRaw))return BigInt(data.amountRaw);
  return null;
};

// Signature of each wallet-signed claim (the wallet pays the fee, so it signs first).
export async function signedClaimSignatures(appState,session,results){
  const {Transaction}=await appState.getSolana(),out=[];
  for(const result of results){
    const encoded=typeof result?.walletSignedTransaction==='string'?[result.walletSignedTransaction]
      :Array.isArray(result?.walletSignedTransactions)?result.walletSignedTransactions:[];
    for(const item of encoded){
      const first=Transaction.from(appState.base64ToBytes(item)).signatures[0];
      if(String(first?.publicKey)!==session.address||!first.signature)return null;
      out.push(appState.bs58.encode(first.signature));
    }
  }
  return out.length?out:null;
}

export async function watchClaimPayments(appState,session,{results,preparedList,onConfirmed,pollMs=1000,maxPolls=90,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
  try{
    if(preparedList.some(data=>data?.pairedClaimOriginal===true||data?.mode==='x-recipient-wallet-v1'))return false;
    const signatures=await signedClaimSignatures(appState,session,results);if(!signatures)return false;
    const amounts=preparedList.map(lamportsOf);
    const amountLamports=amounts.every(value=>value!==null)?amounts.reduce((sum,value)=>sum+value,0n).toString():null;
    for(let n=0;n<maxPolls;n++){
      await sleep(pollMs);
      const rpc=await appState.getTradePreviewConnection();
      const seen=(await rpc.getSignatureStatuses(signatures).catch(()=>null))?.value;
      if(!Array.isArray(seen)||seen.length!==signatures.length)continue;
      if(seen.some(row=>row?.err))return false;
      if(seen.every(row=>['confirmed','finalized'].includes(row?.confirmationStatus))){
        onConfirmed({amountLamports,signatures});return true;
      }
    }
  }catch{}
  return false;
}

export const confirmedClaimMessage=({amountLamports},format,what='claim')=>
  `${amountLamports?`Paid ${format(amountLamports)} SOL`:'Paid'} (${what}). Confirmed on Solana; the final check finishes in the background.`;
