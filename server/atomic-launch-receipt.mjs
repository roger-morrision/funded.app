import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {decodeAtomicLaunchInstruction} from '../atomic-launch.js';
import {DEVELOPER_TOKEN_LOCK_PROGRAMS} from '../developer-token-lock.js';
import {metadataStatementHash,launchIntentHash} from '../atomic-launch-authorization.js';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {directedGrossUnits} from '../mint-router-v3.js';
import {agencySelectionMask} from '../agency-mint-router-v3.js';

export function atomicTransactionKeys(tx) {
  const message=tx.transaction.message;
  return [...(message.staticAccountKeys||message.accountKeys||[]),...(tx.meta?.loadedAddresses?.writable||[]),...(tx.meta?.loadedAddresses?.readonly||[])].map(k=>new PublicKey(k.pubkey||k));
}
export function atomicLaunchInstructions(tx,{programId}={}) {
  const message=tx.transaction.message,keys=atomicTransactionKeys(tx);
  return (message.compiledInstructions||message.instructions||[]).flatMap(ix=>{
    const program=keys[ix.programIdIndex];
    const data=Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data||[]);
    if(data.subarray(0,8).toString('hex')!=='2b9047aefe10b934')return [];
    if(programId?program?.toBase58()!==String(programId):!DEVELOPER_TOKEN_LOCK_PROGRAMS.includes(program?.toBase58()))return [];
    const indexes=Array.from(ix.accountKeyIndexes||ix.accounts||[]);
    const metas=indexes.map(index=>({pubkey:keys[index],isSigner:index<message.header.numRequiredSignatures,
      isWritable:typeof message.isAccountWritable==='function'?message.isAccountWritable(index):
        index<(message.staticAccountKeys||message.accountKeys).length
          ? index<message.header.numRequiredSignatures?index<message.header.numRequiredSignatures-message.header.numReadonlySignedAccounts:index<(message.staticAccountKeys||message.accountKeys).length-message.header.numReadonlyUnsignedAccounts
          :index<(message.staticAccountKeys||message.accountKeys).length+(tx.meta?.loadedAddresses?.writable?.length||0)}));
    return [{...decodeAtomicLaunchInstruction({data,keys:metas,programId:program}),outerInstruction:ix}];
  });
}

// Expand only validated signed atomic payloads; arbitrary CPI logs are never
// accepted as substitutes for the original precise instruction evidence.
export function launchReceiptInstructions(tx) {
  const message=tx.transaction.message,keys=atomicTransactionKeys(tx);
  const expanded=atomicLaunchInstructions(tx).flatMap(launch=>launch.instructions.map(ix=>({
    programIdIndex:keys.findIndex(key=>key.equals(ix.programId)),
    accounts:ix.keys.map(meta=>keys.findIndex(key=>key.equals(meta.pubkey))),data:ix.data,
  })));
  return [...(message.compiledInstructions||message.instructions||[]),...expanded];
}

export async function verifyAtomicLaunchAuthorization({transaction,signature,policy,metadata,authorization,programId,cluster,enabled}) {
  if(cluster!=='devnet'||enabled!==true)throw Error('Verified Devnet atomic launch capability is required.');
  if(policy.cluster!==cluster)throw Error('Atomic launch network does not match.');
  if(!transaction?.meta||transaction.meta.err!==null||transaction.transaction?.signatures?.[0]!==signature)
    throw Error('Successful finalized launch receipt is required.');
  if(!metadata||metadata.mint!==policy.mint||metadata.creatorWallet!==policy.creatorWallet)
    throw Error('Atomic metadata identity does not match the launch.');
  const metadataHash=await metadataStatementHash(metadata),intentHash=await launchIntentHash(policy,metadataHash);
  if(authorization?.kind!=='atomic-launch-v1'||authorization.version!==1||authorization.intentHash!==intentHash||authorization.metadataStatementHash!==metadataHash)
    throw Error('Atomic launch policy or metadata commitment does not match.');
  const keys=atomicTransactionKeys(transaction),signers=keys.slice(0,transaction.transaction.message.header.numRequiredSignatures).map(String);
  if(String(keys[0])!==policy.creatorWallet||!signers.includes(policy.creatorWallet)||!signers.includes(policy.mint))
    throw Error('Atomic launch requires the exact creator and mint transaction signers.');
  const launches=atomicLaunchInstructions(transaction,{programId});
  if(launches.length!==1||launches[0].intentHash!==intentHash)
    throw Error('Approved atomic program launch intent is missing or ambiguous.');
  const init=launches[0].initializeInstruction;
  if(String(init.keys[1].pubkey)!==policy.creatorWallet||String(init.keys[2].pubkey)!==policy.mint)
    throw Error('Atomic initializer creator or mint does not match.');
  const terms=canonicalLaunchPolicy(policy);
  if(String(init.keys[0].pubkey)!==terms.feeRouterInitialAuthority
    ||JSON.stringify(launches[0].directedUnits)!==JSON.stringify(directedGrossUnits({creatorWalletPercent:terms.creatorWalletPercent,holderAirdropPercent:terms.holderAirdropPercent,solClaimPercent:terms.solClaimPercent}))
    ||launches[0].selectedMask!==agencySelectionMask(terms.marketingAgency?.selectedAgents)
    ||String(launches[0].configRevision)!==terms.marketingAgency?.configRevision)
    throw Error('Atomic initializer financial or agency terms do not match.');
  return {kind:'atomic-launch-v1',version:1,intentHash,metadataStatementHash:metadataHash};
}
