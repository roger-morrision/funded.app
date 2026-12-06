import { airdropClaimState } from '../../../airdrop-directory-model.js';

// One short status per $RICH holder allocation, taken from the verified airdrop vault
// instead of a fixed "pending" label. `reserves` is the /api/airdrops/reserves reply,
// or null while it loads.
export function airdropDirectoryStatus(reserves, mint, cluster, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (reserves === null || reserves === undefined) return 'Checking status…';
  if (!Array.isArray(reserves.reserves) || reserves.cluster !== cluster) return 'Status unavailable';
  const reserve = reserves.reserves.find(row => row?.mint === mint);
  if (!reserve) return 'Status unavailable';
  const claim = airdropClaimState(reserve, nowSeconds);
  if (claim.published) {
    const wallets = Number(reserve.leafCount);
    const snapshot = Number.isSafeInteger(wallets) && wallets > 0
      ? `Snapshot taken · ${wallets.toLocaleString()} ${wallets === 1 ? 'wallet' : 'wallets'}` : 'Snapshot taken';
    return `${snapshot} · ${claim.status === 'closed' ? 'distribution closed' : 'automatic delivery'}`;
  }
  if (reserve.status === 'funded' && reserve.verified === true) return 'Vault funded · awaiting migration snapshot';
  return 'Vault funding not verified';
}
