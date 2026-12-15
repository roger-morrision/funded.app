import { requireSolanaCluster, SOLANA_GENESIS } from './solana-network.js';
import {isPinnedMetadataUri} from './metadata-publication.js';
export const LEGACY_DEVNET_METADATA_ORIGIN = 'https://metadata.funded.vip';

// Only deployment configuration may choose the host. Never derive this from an
// upload or a request Host header. Local HTTP is useful for isolated previews.
export function normalizeDevnetMetadataOrigin(value = 'https://richpad.fun') {
  const input = String(value).trim();
  let url;
  try { url = new URL(input); } catch { throw new Error('Devnet metadata origin must be an HTTPS origin.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || /[\s\\]/.test(input) || !/^https?:\/\/[^/?#]+\/?$/i.test(input)) {
    throw new Error('Devnet metadata origin must be an HTTPS origin without credentials, path, query, or fragment.');
  }
  return url.origin;
}

// Keep the configured value in a named, immutable literal. The stopped-image
// reader checks this exact client input independently of build-settings.json.
const browserMetadata = typeof __FUNDED_DEVNET_METADATA_ORIGIN__ === 'undefined' ? null
  : Object.freeze({ fundedDevnetMetadataOrigin: __FUNDED_DEVNET_METADATA_ORIGIN__ });
export const DEVNET_METADATA_ORIGIN = normalizeDevnetMetadataOrigin(
  browserMetadata?.fundedDevnetMetadataOrigin || import.meta.env?.VITE_DEVNET_METADATA_ORIGIN || undefined);

export function devnetMetadataUri(mint, origin = DEVNET_METADATA_ORIGIN) {
  return `${normalizeDevnetMetadataOrigin(origin)}/devnet-metadata/${mint}`;
}

// New launches use the public app's compact read-only alias. Existing metadata
// and image URLs retain their configured origin and remain valid.
export const devnetLaunchMetadataUri = (mint, origin = DEVNET_METADATA_ORIGIN) => `${normalizeDevnetMetadataOrigin(origin)}/m/${mint}`;
// Historical mints retain their immutable metadata URI after the domain move.
export const isDevnetLaunchMetadataUri = (uri, mint) =>
  uri === devnetLaunchMetadataUri(mint) || uri === `https://richpad.fun/m/${mint}` || uri === `https://funded.vip/m/${mint}`;

export function devnetImageUri(mint, origin = DEVNET_METADATA_ORIGIN) {
  return `${normalizeDevnetMetadataOrigin(origin)}/devnet-images/${mint}`;
}

export function devnetBannerUri(mint, origin = DEVNET_METADATA_ORIGIN) {
  return `${normalizeDevnetMetadataOrigin(origin)}/devnet-banners/${mint}`;
}

export function isDevnetBannerUri(uri, mint) {
  return uri === devnetBannerUri(mint) || uri === devnetBannerUri(mint, LEGACY_DEVNET_METADATA_ORIGIN)
    || uri === devnetBannerUri(mint, 'https://funded.vip') || isPinnedMetadataUri(uri);
}

export function isDevnetImageUri(uri, mint) {
  return uri === devnetImageUri(mint) || uri === devnetImageUri(mint, LEGACY_DEVNET_METADATA_ORIGIN)
    || uri === devnetImageUri(mint, 'https://funded.vip') || isPinnedMetadataUri(uri);
}

export function metadataStatement(record) {
  const cluster=requireSolanaCluster(record.cluster || 'devnet');
  const fields = ['mint', 'creatorWallet', 'name', 'symbol', 'description', 'tagline', 'roadmap', 'website', 'x', 'telegram', 'discord', 'imageSha256'];
  if (record.bannerSha256) fields.push('bannerSha256');
  const payload=JSON.stringify(Object.fromEntries(fields.map(key => [key, record[key] || ''])));
  // Preserve legacy Devnet signatures; Mainnet signatures bind the full genesis.
  return cluster==='devnet' ? `funded.vip Devnet metadata v${record.bannerSha256 ? '2' : '1'}\n${payload}`
    : `funded.vip token metadata v3\n${cluster}\n${SOLANA_GENESIS[cluster]}\n${payload}`;
}
