import {createHash} from 'node:crypto';
import {SOLANA_GENESIS,requireSolanaCluster} from '../solana-network.js';

const address=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
// This is a derived index of proofs produced by the existing verifiers, never
// a payout ledger. Exact verifier inputs remain the key; edits force reproof.
export function createPaymentProofCache({store,cluster,kind,maxEntries=5000,nativeOnly=false}) {
 requireSolanaCluster(cluster);
 if(!['daily','referral','automatic','direct'].includes(kind))throw Error('Unsupported payment proof kind.');
 const memory=new Map();
 const fingerprint=input=>createHash('sha256').update(JSON.stringify({version:1,scope:'payment-proof',cluster,kind,input})).digest('hex');
 const valid=proof=>proof&&signature.test(proof.signature||'')&&Number.isSafeInteger(proof.slot)&&proof.slot>0
  &&address.test(proof.to||proof.recipient||'')&&address.test(proof.feePayer||'')
  &&Number.isSafeInteger(proof.feeLamports)&&proof.feeLamports>=0
  &&/^[1-9]\d*$/.test(String(proof.amountLamports??proof.amount))
  &&BigInt(proof.amountLamports??proof.amount)<=BigInt(Number.MAX_SAFE_INTEGER)
  &&(proof.actualReceivedLamports===undefined||Number.isSafeInteger(proof.actualReceivedLamports))
  &&(!['daily','automatic'].includes(kind)||Number.isSafeInteger(proof.amountLamports)
    &&Number.isSafeInteger(proof.actualReceivedLamports)
    &&Number.isSafeInteger(proof.recipientRentLamports??0)&&(proof.recipientRentLamports??0)>=0
    &&BigInt(proof.actualReceivedLamports)===BigInt(proof.amountLamports)-(proof.feePayer===proof.to?BigInt(proof.feeLamports)+BigInt(proof.recipientRentLamports??0):0n))
  &&(proof.cluster===undefined||proof.cluster===cluster)
  &&(proof.genesisHash===undefined||proof.genesisHash===SOLANA_GENESIS[cluster]);
 const remember=(key,proof)=>{if(memory.size>=maxEntries)memory.delete(memory.keys().next().value);memory.set(key,structuredClone(proof));};
 return {
  async get(input,accept=()=>true){
   const key=fingerprint(input);
   if(memory.has(key))return accept(memory.get(key))?structuredClone(memory.get(key)):undefined;
   // Branded product facts require this process's native verification first.
   // Persisted JSON remains a historical hint, never proof admission on restart.
   if(nativeOnly)return undefined;
   try{
    const entry=(await store?.readReceiptProofs?.([key])||[]).find(row=>row.key===key);
    if(entry?.scope!=='payment-proof-v1'||entry.kind!==kind||entry.cluster!==cluster||entry.commitment!=='finalized'
      ||!Number.isFinite(Date.parse(entry.verifiedAt))||!valid(entry.proof)||!accept(entry.proof))return undefined;
    remember(key,entry.proof);return structuredClone(entry.proof);
   }catch{return undefined;}
  },
  async set(input,proof){
   if(!valid(proof))return;
   const key=fingerprint(input);remember(key,proof);
   try{await store?.writeReceiptProofs?.([{key,scope:'payment-proof-v1',kind,cluster,commitment:'finalized',verifiedAt:new Date().toISOString(),proof}]);}catch{/* RPC-verified proof remains usable when the derived index is offline. */}
  },
 };
}
