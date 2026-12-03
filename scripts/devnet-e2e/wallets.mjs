import { Keypair } from '@solana/web3.js';
import { retryTransient } from './retry.mjs';

const TRANSFER_FEE = 5_000n;

// Throwaway wallets exist only in memory. `chain` supplies balance/transfer/rentFloor.
export function createWalletManager({ chain, funder, budget, keypairFactory = () => Keypair.generate() }) {
  const wallets = new Map();
  const log = [];
  return {
    create(label) {
      if (wallets.has(label)) throw new Error(`Wallet ${label} already exists.`);
      const keypair = keypairFactory();
      wallets.set(label, keypair);
      return keypair;
    },
    get: label => wallets.get(label),
    async fund(flowId, label, lamports) {
      const keypair = wallets.get(label);
      if (!keypair) throw new Error(`Unknown wallet ${label}.`);
      budget.reserve(flowId, lamports);
      const signature = await retryTransient(() => chain.transfer(funder, keypair.publicKey, lamports));
      log.push({ kind: 'fund', label, lamports: String(lamports), signature });
      return signature;
    },
    // Never throws: failures are returned so cleanup cannot mask the flow error.
    async refundAll() {
      const failures = [];
      const rentFloor = BigInt(await chain.rentFloor().catch(() => 890_880));
      for (const [label, keypair] of wallets) {
        try {
          const balance = BigInt(await retryTransient(() => chain.balance(keypair.publicKey)));
          const refund = balance - rentFloor - TRANSFER_FEE;
          if (refund <= 0n) continue;
          const signature = await retryTransient(() => chain.transfer(keypair, funder.publicKey, refund));
          log.push({ kind: 'refund', label, lamports: String(refund), signature });
        } catch (error) { failures.push({ label, error: String(error.message || error) }); }
      }
      return failures;
    },
    log: () => log.slice(),
  };
}
