import { createHash } from 'node:crypto';
import { PublicKey, SystemProgram, Transaction } from '@solana/web3.js';

export function createChain(connection) {
  async function sendFinalized(instructions, signers) {
    const block = await connection.getLatestBlockhash('finalized');
    const tx = new Transaction({ recentBlockhash: block.blockhash, feePayer: signers[0].publicKey }).add(...instructions);
    tx.sign(...signers);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    const done = await connection.confirmTransaction({ signature, blockhash: block.blockhash, lastValidBlockHeight: block.lastValidBlockHeight }, 'finalized');
    if (done.value.err !== null) throw new Error(`Devnet transaction failed: ${signature}`);
    const status = await connection.getSignatureStatus(signature, { searchTransactionHistory: true });
    if (status.value?.confirmationStatus !== 'finalized' || status.value.err) throw new Error(`Devnet transaction is not finalized: ${signature}`);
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
      return BigInt(tx.meta.postBalances[index]) - BigInt(tx.meta.preBalances[index]);
    },
  };
}
