import { PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';

export function normalizeLargestTokenAccounts(result) {
  const rows = Array.isArray(result?.value) ? result.value : [];
  const accounts = rows.flatMap(row => {
    const amount = String(row?.amount ?? '');
    const decimals = Number(row?.decimals);
    const address = row?.address?.toBase58?.() || String(row?.address || '');
    if (!address || !/^\d+$/.test(amount) || BigInt(amount) <= 0n || !Number.isInteger(decimals) || decimals < 0) return [];
    return [{ address, amount, decimals, uiAmountString: String(row?.uiAmountString ?? row?.uiAmount ?? Number(amount) / (10 ** decimals)) }];
  });
  return {
    accounts,
    count: accounts.length,
    coverage: rows.length >= 20 ? 'lower-bound' : 'complete-account-list',
    source: 'solana-getTokenLargestAccounts',
  };
}

export function attachVerifiedTokenAccountWallets(sample, infos, mint) {
  const mintBytes = new PublicKey(mint).toBuffer();
  return {
    ...sample,
    accounts: sample.accounts.map((account, index) => {
      const info = infos?.[index];
      const data = info?.data;
      const tokenProgram = info?.owner?.equals?.(TOKEN_PROGRAM_ID) || info?.owner?.equals?.(TOKEN_2022_PROGRAM_ID);
      const verified = tokenProgram && Buffer.isBuffer(data) && data.length >= 165
        && data[108] !== 0 && data.subarray(0, 32).equals(mintBytes);
      return { ...account, wallet: verified ? new PublicKey(data.subarray(32, 64)).toBase58() : null };
    }),
  };
}

// RPC providers refuse a mint-only scan of the classic Token program ("too many
// accounts requested"). Every classic token account is exactly 165 bytes, so the
// size filter changes no result and lets the scan run. Token-2022 accounts can
// carry extensions and keep the mint filter alone.
export function mintTokenAccountFilters(mint, tokenProgram) {
  const filters = [{ memcmp: { offset: 0, bytes: String(mint) } }];
  return tokenProgram?.equals?.(TOKEN_PROGRAM_ID) ? [{ dataSize: 165 }, ...filters] : filters;
}

export function normalizeAllTokenAccounts(rows, mint, tokenProgram) {
  const mintBytes = new PublicKey(mint).toBuffer();
  const accounts = rows.map(row => {
    const data = row?.account?.data;
    if (!Buffer.isBuffer(data) || data.length < 165 || !row.account.owner?.equals?.(tokenProgram)
      || !data.subarray(0, 32).equals(mintBytes) || data[108] === 0) {
      throw new Error('The complete token account scan contains an unverified account.');
    }
    const amount = data.readBigUInt64LE(64);
    return amount > 0n ? { address: row.pubkey.toBase58(), wallet: new PublicKey(data.subarray(32, 64)).toBase58(), amount: amount.toString() } : null;
  }).filter(Boolean);
  return { accounts, count: accounts.length, coverage: 'complete-account-list', source: 'solana-getProgramAccounts' };
}
