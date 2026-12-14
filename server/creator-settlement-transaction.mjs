import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { PublicKey, Transaction } from '@solana/web3.js';
import { signTransaction } from './transaction-signing.mjs';
import { trackProcessOperation } from './process-lifecycle.mjs';
import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';

export function prepareCreatorSettlement({ instruction, authority, blockhash }) {
  if (!blockhash) throw new Error('A recent Devnet blockhash is required.');
  const instructions = Array.isArray(instruction) ? instruction : [instruction];
  if (!instructions.length || instructions.some(value => !value)) throw new Error('Approved payout instructions are required.');
  const transaction = new Transaction({ feePayer:new PublicKey(authority), recentBlockhash:blockhash }).add(...instructions);
  return transaction.serialize({ requireAllSignatures:false, verifySignatures:false }).toString('base64');
}

export function verifyCreatorSettlement({ signedTransaction, instruction, authority, creator }) {
  if (typeof signedTransaction !== 'string' || signedTransaction.length > 2400
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(signedTransaction)) throw new Error('Invalid creator-signed transaction encoding.');
  let transaction;
  try { transaction = Transaction.from(Buffer.from(signedTransaction, 'base64')); }
  catch { throw new Error('Creator-signed transaction cannot be decoded.'); }
  if (!transaction.recentBlockhash) throw new Error('Creator-signed transaction has no blockhash.');
  const instructions = Array.isArray(instruction) ? instruction : [instruction];
  if (!instructions.length || instructions.some(value => !value)) throw new Error('Approved payout instructions are required.');
  const expected = new Transaction({ feePayer:new PublicKey(authority), recentBlockhash:transaction.recentBlockhash }).add(...instructions);
  const message = expected.serializeMessage();
  if (!transaction.serializeMessage().equals(message)) throw new Error('Creator-signed transaction changes the approved payout.');
  const creatorKey = new PublicKey(creator);
  const creatorSignature = transaction.signatures.find(entry => entry.publicKey.equals(creatorKey))?.signature;
  if (!creatorSignature || !nacl.sign.detached.verify(message, creatorSignature, creatorKey.toBytes())) {
    throw new Error('The launch creator has not signed the exact payout transaction.');
  }
  const authoritySignature = transaction.signatures.find(entry => entry.publicKey.equals(new PublicKey(authority)))?.signature;
  if (authoritySignature) throw new Error('The router authority signature must be added by the server.');
  return transaction;
}

export async function submitCreatorSettlement(options) {
  refuseSelectedLegacySigner();
  const {connection,transaction,authority,automatic=false,timeoutMs=90_000,pollMs=1000,waitForFinalization=true}=options;
  if(!waitForFinalization){
    // Opt-in only for callers that already persisted the signed transaction.
    // Timing out an in-flight send never proves failure or permits a new send.
    const pending=Object.assign(new Error('The signed claim is awaiting payment verification.'),{code:'V3_CLAIM_PENDING'});
    let expired=false,timer;
    try{
      return await Promise.race([
        trackProcessOperation('creator-settlement-journaled-send',async()=>{
          const valid=await connection.isBlockhashValid(transaction.recentBlockhash,'confirmed');
          refuseSelectedLegacySigner();
          if(expired)throw pending;
          if(!valid.value)throw new Error('Claim blockhash expired; reconcile its saved journal.');
          // This mode sends the already signed durable journal byte-for-byte.
          if(!transaction.verifySignatures())throw new Error('The journaled claim transaction is not fully signed.');
          if(expired)throw pending;
          const signature=bs58.encode(transaction.signature);
          const submitted=await connection.sendRawTransaction(transaction.serialize(),{
            skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2});
          if(submitted!==signature)throw new Error('RPC returned a different claim transaction signature.');
          return signature;
        }),
        new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(pending);},timeoutMs);}),
      ]);
    }finally{expired=true;clearTimeout(timer);}
  }
  const valid = await connection.isBlockhashValid(transaction.recentBlockhash, 'confirmed');
  if (!valid.value) throw Object.assign(new Error(automatic
    ? 'Automatic settlement blockhash expired; prepare a fresh transaction.'
    : 'Creator approval expired. Prepare and sign a fresh transaction.'), {statusCode:409});
  await signTransaction(transaction, [authority], { mode: 'partial' });
  refuseSelectedLegacySigner();
  const signature = bs58.encode(transaction.signature);
  try {
    const submitted = await connection.sendRawTransaction(transaction.serialize(), {
      skipPreflight:false, preflightCommitment:'confirmed', maxRetries:2 });
    if (submitted !== signature) throw new Error('RPC returned a different settlement transaction signature.');
  } catch (error) {
    if (!/429|too many requests|timed? out|fetch failed|network/i.test(String(error?.message || error))) throw error;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let status;
    try { status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory:true })).value?.[0]; }
    catch (error) {
      if (!/429|too many requests|timed? out|fetch failed|network/i.test(String(error?.message || error))) throw error;
      await new Promise(resolve => setTimeout(resolve, pollMs));
      continue;
    }
    if (status?.err) throw new Error(`${automatic ? 'Automatic' : 'Creator-approved'} settlement failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'finalized') return signature;
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
  throw new Error(`${automatic ? 'Automatic' : 'Creator-approved'} settlement ${signature} has no verified finalized receipt; reconcile before retrying.`);
}

export async function verifyFinalizedSettlementDelta({ connection, signature, router, recipient, amountLamports }) {
  const row = await connection.getTransaction(signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
  if (!row || row.meta?.err || !row.transaction?.signatures?.includes(signature)) {
    throw new Error('Finalized settlement transaction evidence is unavailable or failed.');
  }
  const keys = row.transaction.message.accountKeys;
  if (!Array.isArray(keys) || !Array.isArray(row.meta?.preBalances) || !Array.isArray(row.meta?.postBalances)) {
    throw new Error('Finalized settlement balance evidence is incomplete.');
  }
  const address = key => typeof key === 'string' ? key : key?.toBase58?.();
  const routerIndex = keys.findIndex(key => address(key) === new PublicKey(router).toBase58());
  const recipientIndex = keys.findIndex(key => address(key) === new PublicKey(recipient).toBase58());
  if (routerIndex < 0 || recipientIndex < 0 || routerIndex === recipientIndex) throw new Error('Settlement accounts are missing from finalized evidence.');
  const balances = [row.meta.preBalances[routerIndex], row.meta.postBalances[routerIndex],
    row.meta.preBalances[recipientIndex], row.meta.postBalances[recipientIndex]];
  if (!balances.every(Number.isSafeInteger)) throw new Error('Finalized settlement balances exceed exact JavaScript integer range.');
  const amount = BigInt(amountLamports);
  if (BigInt(row.meta.preBalances[routerIndex]) - BigInt(row.meta.postBalances[routerIndex]) !== amount
    || BigInt(row.meta.postBalances[recipientIndex]) - BigInt(row.meta.preBalances[recipientIndex]) !== amount) {
    throw new Error('Finalized settlement lacks the exact router debit and recipient credit.');
  }
  return true;
}

export async function creatorSettlementRetryState({ connection, signatures, blockhash, receiptAddress, lastValidBlockHeight }) {
  const candidates = [...new Set((signatures || []).filter(Boolean))];
  if (!candidates.length || !blockhash) return { retry:false, reason:'Saved payout signature or blockhash is missing; manual reconciliation is required.' };
  const receipts = (await connection.getSignatureStatuses(candidates, { searchTransactionHistory:true })).value || [];
  if (receipts.some(receipt => receipt && !receipt.err)) return { retry:false, reason:'A prior payout transaction is on chain; wait for finalized claim evidence.' };
  if (receipts.length !== candidates.length) return { retry:false, reason:'Payout receipt evidence is incomplete.' };
  if (receipts.every(receipt => receipt?.err&&receipt.confirmationStatus==='finalized'))
    return { retry:true, reason:'Every saved payout transaction failed at finalized commitment.' };
  if(receipts.some(receipt=>receipt!==null))return{retry:false,reason:'Prior failure is not finalized; reconcile before signing again.'};
  if(candidates.length===1){
    const {expiredTransactionAbsent}=await import('./expired-transaction-recovery.mjs');
    if(await expiredTransactionAbsent(connection,{signature:candidates[0],blockhash,receiptAddress,lastValidBlockHeight}))
      return{retry:true,reason:'Finalized expiry and absent transaction and immutable receipt verified.'};
  }
  return{retry:false,reason:'Expiry alone cannot prove non-payment; reconcile the transaction and immutable receipt before retrying.'};
}
