import bs58 from 'bs58';
import { ComputeBudgetProgram, PublicKey, TransactionMessage,
  VersionedTransaction } from '@solana/web3.js';
import { signTransaction } from './transaction-signing.mjs';
import {hasValidBuybackAuthoritySignature,verifyBuybackLifetime} from './buyback-signing-lifetime.mjs';
import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';

export function prepareV3BuybackTransaction({ instruction, authority,
  blockhash, lookupTable, setupInstructions=[],computeUnitLimit=350_000,computeUnitPriceMicroLamports=0 }) {
  if(!Number.isSafeInteger(computeUnitLimit)||computeUnitLimit<10000||computeUnitLimit>1400000
    ||!Number.isSafeInteger(computeUnitPriceMicroLamports)||computeUnitPriceMicroLamports<0)
    throw new Error('Invalid buyback compute budget.');
  const message=new TransactionMessage({ payerKey:new PublicKey(authority),
    recentBlockhash:blockhash, instructions:[
      ComputeBudgetProgram.setComputeUnitLimit({ units:computeUnitLimit }),
      ...(computeUnitPriceMicroLamports?[ComputeBudgetProgram.setComputeUnitPrice({microLamports:computeUnitPriceMicroLamports})]:[]),
      ...setupInstructions, instruction,
    ] })
    .compileToV0Message([lookupTable]);
  const transaction=new VersionedTransaction(message);
  if (transaction.serialize().length > 1232)
    throw new Error('The protected V3 buyback transaction exceeds Solana size limits.');
  return Buffer.from(transaction.serialize()).toString('base64');
}

export async function submitV3BuybackTransaction(options) {
  refuseSelectedLegacySigner();
  const {connection,transaction,authority,lifetime=null,timeoutMs=90_000,pollMs=1000}=options;
  if(lifetime&&lifetime.blockhash!==transaction.message.recentBlockhash)throw new Error('Signing lifetime differs from the original transaction.');
  if(lifetime)await verifyBuybackLifetime(connection,lifetime,{minimumRemainingBlocks:10});
  else if (!(await connection.isBlockhashValid(transaction.message.recentBlockhash,
    'confirmed')).value)
    throw new Error('The protected V3 quote expired; prepare a fresh buyback.');
  refuseSelectedLegacySigner();
  if(!hasValidBuybackAuthoritySignature(transaction,authority))await signTransaction(transaction, [authority]);
  refuseSelectedLegacySigner();
  const signature=bs58.encode(transaction.signatures[0]);
  try {
    const submitted=await connection.sendRawTransaction(transaction.serialize(),{
      skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2,
      ...(lifetime?{minContextSlot:lifetime.minContextSlot}:{}) });
    if (submitted!==signature) throw new Error('RPC changed the V3 buyback signature.');
  } catch(error) {
    if (!/429|too many requests|timed? out|fetch failed|network/i.test(String(error?.message||error)))
      throw error;
  }
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline) {
    let row;
    try { row=(await connection.getSignatureStatuses([signature],{
      searchTransactionHistory:true })).value?.[0]; }
    catch(error) {
      if (!/429|too many requests|timed? out|fetch failed|network/i.test(String(error?.message||error)))
        throw error;
      await new Promise(resolve=>setTimeout(resolve,pollMs));continue;
    }
    if(row?.err) throw new Error('The protected V3 buyback failed on-chain.');
    if(row?.confirmationStatus==='finalized') return signature;
    await new Promise(resolve=>setTimeout(resolve,pollMs));
  }
  throw new Error(`V3 buyback ${signature} has no finalized receipt; reconcile before retrying.`);
}
