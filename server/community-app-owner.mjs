import {readFileSync} from 'node:fs';
import {Keypair,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';

// The upgrade owner (app treasury) approves each migration snapshot and receives the unclaimed
// remainder. The program rejects a drop whose remainder owner is the hot router authority, so
// the approval is signed by this separate wallet in its own transaction.
export function loadCommunityAppOwner(env=process.env) {
  const path=String(env.FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE||env.FUNDED_ADMIN_OPERATIONS_SIGNER_FILE||'').trim();
  if(!path)return null;
  const text=readFileSync(path,'utf8').trim();
  return Keypair.fromSecretKey(text.startsWith('[')?Uint8Array.from(JSON.parse(text)):bs58.decode(text));
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Idempotent: returns once the approval account is visible at finalized commitment.
export async function ensureSnapshotApproval({connection,service,appOwner,mint,approval,expiresAt,now=Date.now,pollMs=1500}) {
  const deadline=()=>Math.floor(now()/1000)>=expiresAt;
  if(await connection.getAccountInfo(approval,'finalized'))return 'existing';
  if(deadline())throw new Error('Snapshot approval window has closed.');
  const instruction=await service.approvalInstruction({mint,appOwner:appOwner.publicKey.toBase58()});
  const latest=await connection.getLatestBlockhash('finalized');
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:appOwner.publicKey,recentBlockhash:latest.blockhash,
    instructions:[instruction]}).compileToV0Message());
  tx.sign([appOwner]);
  try{await connection.sendRawTransaction(tx.serialize(),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:5});}
  catch(error){
    if(await connection.getAccountInfo(approval,'finalized'))return 'existing';
    throw error;
  }
  while(!deadline()){
    if(await connection.getAccountInfo(approval,'finalized'))return 'approved';
    if(!(await connection.isBlockhashValid(latest.blockhash,'finalized')).value)break;
    await sleep(pollMs);
  }
  if(await connection.getAccountInfo(approval,'finalized'))return 'approved';
  throw new Error('Snapshot approval did not finalize in time.');
}
