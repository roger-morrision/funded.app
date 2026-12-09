import { createHash } from 'node:crypto';
import { PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';

export class UncertainTransactionError extends Error {
  constructor(signature, cause) {
    super(`Devnet transaction needs same-signature reconciliation: ${signature}`, { cause });
    this.signature = signature;
    this.retryable = false;
  }
}

export function createChain(connection, { persistSigned, beforeSign } = {}) {
  async function sendFinalized(instructions, signers) {
    const block = await connection.getLatestBlockhash('finalized');
    const tx = new Transaction({ recentBlockhash: block.blockhash, feePayer: signers[0].publicKey }).add(...instructions);
    if (beforeSign) await beforeSign({ transaction:tx, block });
    tx.sign(...signers);
    const signature = bs58.encode(tx.signature), wire = tx.serialize();
    await persistSigned?.({ signature, transactionBase64: wire.toString('base64'), ...block });
    try {
      const submitted = await connection.sendRawTransaction(wire, { skipPreflight: false });
      if (submitted !== signature) throw new Error('RPC returned a different transaction signature.');
      const done = await connection.confirmTransaction({ signature, ...block }, 'finalized');
      if (done.value.err !== null) throw new Error('Transaction execution failed.');
    } catch (cause) {
      const status = await connection.getSignatureStatus(signature, { searchTransactionHistory: true }).catch(() => null);
      if (status?.value?.confirmationStatus === 'finalized' && status.value.err === null) return signature;
      throw new UncertainTransactionError(signature, cause);
    }
    const status = await connection.getSignatureStatus(signature, { searchTransactionHistory: true }).catch(() => null);
    if (status?.value?.confirmationStatus !== 'finalized' || status.value.err !== null)
      throw new UncertainTransactionError(signature);
    return signature;
  }
  return {
    connection, sendFinalized,
    genesisHash: () => connection.getGenesisHash(),
    balance: publicKey => connection.getBalance(publicKey, 'finalized'),
    rentFloor: () => connection.getMinimumBalanceForRentExemption(0, 'finalized'),
    transfer: (from, to, lamports) => sendFinalized([SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: Number(lamports) })], [from]),
    async programDataSha256(programId) {
      const program = await connection.getAccountInfo(new PublicKey(programId), 'finalized');
      if (!program?.executable) return null;
      const data = await connection.getAccountInfo(new PublicKey(program.data.subarray(4, 36)), 'finalized');
      return data ? createHash('sha256').update(data.data).digest('hex') : null;
    },
    async accountDelta(signature, address) {
      const tx = await connection.getTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
      if (!tx?.meta || tx.meta.err) throw new Error(`Transaction ${signature} is unavailable or failed.`);
      const message = tx.transaction.message;
      const keys = message.getAccountKeys
        ? message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses }).keySegments().flat()
        : message.accountKeys;
      const index = keys.findIndex(key => key.toBase58() === String(address));
      if (index < 0) return 0n;
      const before = tx.meta.preBalances[index], after = tx.meta.postBalances[index];
      if (![before, after].every(value => Number.isSafeInteger(value) && value >= 0))
        throw new Error('Recipient balances must be exact safe integers.');
      return BigInt(after) - BigInt(before);
    },
  };
}
