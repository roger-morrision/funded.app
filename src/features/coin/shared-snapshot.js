// Server snapshots are display data. Trading and payment verification keep their
// independent fresh reads. Older deployments retain the direct-read fallback.
export async function readSharedCoinSnapshot({apiRequest,mint,cluster,PublicKey,readDirect}){
  try{
    const response=await apiRequest(`/api/tokens/${encodeURIComponent(mint)}/onchain`);
    const data=response?.available?response.data:null;
    if(data?.mint===mint&&data.cluster===cluster&&Number.isSafeInteger(data.slot)
      &&data.freshness?.commitment==='finalized'&&data.mintInfo?.value?.owner){
      return {...data,mintInfo:{...data.mintInfo,value:{...data.mintInfo.value,owner:new PublicKey(data.mintInfo.value.owner)}}};
    }
  }catch{/* The direct display reader remains available during server upgrades. */}
  return readDirect();
}
