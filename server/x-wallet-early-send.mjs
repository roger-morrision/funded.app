import {createHash} from 'node:crypto';
import {PublicKey,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {withoutAppSignature,rememberEarlyApproval} from './x-wallet-presign.mjs';

// A Devnet blockhash lives about 35 s, and the X claim route re-reads settlement, policy,
// funding and fee proofs (several seconds each through the RPC gateway) before it reaches
// the send. An approval for an exact co-signed X draft is therefore broadcast as soon as
// the request arrives. Nothing is recorded here: the regular path archives and verifies
// the same original (the remembered approval lets it do so even without the request body).
// Every phase creates a never-closed account or receipt, so a landing can never repeat.
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export function findCoSignedXDraft({state,rewards,mint,wallet,walletApprovalId}){
 const drafts=[];
 for(const plan of Object.values(rewards?.schedules||{}))if(plan?.kind==='x'&&plan.mint===mint)drafts.push(...Object.values(plan.xWalletAttempts||{}));
 for(const row of Object.values(state?.v3CreatorRewardFunding||{}))if(row?.mint===mint)drafts.push(...Object.values(row.xWalletPreFunding?.attempts||{}));
 const found=drafts.filter(a=>a?.walletApprovalId===walletApprovalId);
 if(found.length!==1)return null;
 const a=found[0];
 return a.presign&&a.state==='awaiting-wallet'&&!a.walletSignedTransaction&&!a.transactionBase64&&a.request?.wallet===wallet?a:null;
}

// Returns the completed original when the wallet signed exactly the co-signed message.
export function completeEarlyXApproval({saved,signed,wallet}){
 const authority=String(saved.request?.accountRentPayer||'');
 const tx=Transaction.from(Buffer.from(withoutAppSignature(signed,authority),'base64'));
 if(digest(tx.serializeMessage())!==saved.presign.messageHash||tx.recentBlockhash!==saved.blockhash)return null;
 if(tx.signatures.length!==2||String(tx.signatures[0].publicKey)!==wallet||String(tx.signatures[1].publicKey)!==authority)return null;
 tx.addSignature(new PublicKey(authority),Buffer.from(bs58.decode(saved.presign.authoritySignature)));
 return tx.verifySignatures()?tx:null;
}

export async function sendApprovedXEarly({store,rewardStore,connection,mint,wallet,input,log=console.log}){
 try{
  const walletApprovalId=input?.walletApprovalId,signed=input?.walletSignedTransaction;
  if(!/^[a-f0-9]{64}$/.test(String(walletApprovalId||''))||typeof signed!=='string'||signed.length>2400)return null;
  const [state,rewards]=await Promise.all([store.read(),rewardStore.read()]);
  const saved=findCoSignedXDraft({state,rewards,mint,wallet,walletApprovalId});if(!saved)return null;
  const tx=completeEarlyXApproval({saved,signed,wallet});if(!tx)return null;
  rememberEarlyApproval(walletApprovalId,signed);
  const signature=bs58.encode(tx.signature);
  await connection.sendRawTransaction(tx.serialize(),{skipPreflight:true,preflightCommitment:'confirmed',maxRetries:5}).catch(()=>{});
  log(JSON.stringify({event:'x_wallet_approval_sent_early',phase:saved.phase,walletApprovalId,signature}));
  return signature;
 }catch{return null;}
}
