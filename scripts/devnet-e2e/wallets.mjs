import { Keypair } from '@solana/web3.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import bs58 from 'bs58';
import { retryTransient } from './retry.mjs';

const TRANSFER_FEE = 5_000n;

// Throwaway wallets live in memory. With keyDir, each key is also written there
// before it can be funded, so a crashed run can still be swept (sweep.mjs).
// `chain` supplies balance/transfer/rentFloor.
export function createWalletManager({ chain, funder, budget, keypairFactory = () => Keypair.generate(), keyDir = null }) {
  const wallets = new Map();
  const log = [];
  return {
    create(label) {
      if (wallets.has(label)) throw new Error(`Wallet ${label} already exists.`);
      const keypair = keypairFactory();
      if (keyDir) {
        mkdirSync(keyDir, { recursive: true, mode: 0o700 });
        writeFileSync(join(keyDir, `${label.replace(/[^A-Za-z0-9_-]/g, '_')}-${keypair.publicKey.toBase58()}.key`),
          bs58.encode(keypair.secretKey), { mode: 0o600, flag: 'wx' });
      }
      wallets.set(label, keypair);
      return keypair;
    },
    get: label => wallets.get(label),
    async fund(flowId, label, lamports) {
      const keypair = wallets.get(label);
      if (!keypair) throw new Error(`Unknown wallet ${label}.`);
      budget.reserve(flowId, lamports);
      const signature = await chain.transfer(funder, keypair.publicKey, lamports);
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
          const signature = await chain.transfer(keypair, funder.publicKey, refund);
          log.push({ kind: 'refund', label, lamports: String(refund), signature });
        } catch (error) { failures.push({ label, error: String(error.message || error) }); }
      }
      return failures;
    },
    log: () => log.slice(),
  };
}
