import { requireSolanaCluster } from '../solana-network.js';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {isDeletedDevnetMint} from './deleted-devnet-mints.mjs';
import { devnetImageUri, devnetBannerUri, metadataStatement, LEGACY_DEVNET_METADATA_ORIGIN, normalizeDevnetMetadataOrigin } from '../devnet-metadata.js';
import { canonicalLaunchSocialUrl } from '../launch-social-url.js';

import { MAX_PUBLISHED_IMAGE_BYTES } from '../launch-media-policy.js';
export const MAX_METADATA_IMAGE_BYTES = MAX_PUBLISHED_IMAGE_BYTES;

function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} is invalid or too long.`);
  return value.trim();
}

function imageMime(bytes, declared) {
  if (declared === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return declared;
  if (declared === 'image/jpeg' && bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return declared;
  if (declared === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return declared;
  throw new Error('Image bytes do not match a supported PNG, JPG, or WEBP file.');
}

export function parseSignedMetadata(input,{cluster='devnet',atomicLaunchEnabled=false}={}) {
  requireSolanaCluster(cluster);
  if((input.cluster || 'devnet')!==cluster)throw new Error('Metadata network does not match this deployment.');
  const mint = new PublicKey(String(input.mint || '')).toBase58();
  if(cluster==='devnet'&&isDeletedDevnetMint(mint))throw new Error('This old Devnet launch was permanently removed from the app.');
  const creatorWallet = new PublicKey(String(input.creatorWallet || '')).toBase58();
  const name = text(input.name, 32, 'Token name');
  const symbol = text(input.symbol, 10, 'Ticker');
  if (!name || !/^[A-Z0-9]{1,10}$/.test(symbol)) throw new Error('Token name or ticker is invalid.');
  const imageBase64 = input.imageBase64 || '';
  if (typeof imageBase64 !== 'string' || imageBase64.length > Math.ceil(MAX_METADATA_IMAGE_BYTES / 3) * 4 || (imageBase64 && !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64))) throw new Error('Image must be a PNG, JPG, or WEBP under 600 KB.');
  const image = imageBase64 ? Buffer.from(imageBase64, 'base64') : null;
  if (image && (image.length > MAX_METADATA_IMAGE_BYTES || image.toString('base64') !== imageBase64)) throw new Error('Image encoding is invalid or too large.');
  const imageType = image ? imageMime(image, input.imageType) : null;
  const imageSha256 = image ? createHash('sha256').update(image).digest('hex') : '';
  if (String(input.imageSha256 || '') !== imageSha256) throw new Error('Image checksum does not match the signed metadata.');
  const bannerBase64 = input.bannerBase64 || '';
  if (typeof bannerBase64 !== 'string' || bannerBase64.length > Math.ceil(MAX_METADATA_IMAGE_BYTES / 3) * 4 || (bannerBase64 && !/^[A-Za-z0-9+/]+={0,2}$/.test(bannerBase64))) throw new Error('Banner must be a PNG, JPG, or WEBP under 600 KB.');
  const banner = bannerBase64 ? Buffer.from(bannerBase64, 'base64') : null;
  if (banner && (banner.length > MAX_METADATA_IMAGE_BYTES || banner.toString('base64') !== bannerBase64)) throw new Error('Banner encoding is invalid or too large.');
  const bannerType = banner ? imageMime(banner, input.bannerType) : null;
  const bannerSha256 = banner ? createHash('sha256').update(banner).digest('hex') : '';
  if (String(input.bannerSha256 || '') !== bannerSha256) throw new Error('Banner checksum does not match the signed metadata.');
  const record = {
    mint, creatorWallet, name, symbol,
    ...(cluster!=='devnet'?{cluster}:{}),
    description: text(input.description || '', 280, 'Description'),
    tagline: text(input.tagline || '', 90, 'Tagline'),
    roadmap: text(input.roadmap || '', 420, 'Roadmap'),
    website: canonicalLaunchSocialUrl(input.website || '', 'website'),
    x: canonicalLaunchSocialUrl(input.x || '', 'x'),
    telegram: canonicalLaunchSocialUrl(input.telegram || '', 'telegram'),
    discord: canonicalLaunchSocialUrl(input.discord || '', 'discord'),
    imageSha256,
    ...(bannerSha256 ? { bannerSha256 } : {}),
  };
  if(input.authorization?.kind==='mint-launch-v1') {
    if(cluster!=='devnet'||!atomicLaunchEnabled)throw Error('Mint preparation requires the verified Devnet atomic launch capability.');
    const encoded=String(input.authorization.signature||'');
    const signature=Buffer.from(encoded,'base64');
    if(signature.length!==64||signature.toString('base64')!==encoded
      ||!nacl.sign.detached.verify(new TextEncoder().encode(metadataStatement(record)),signature,new PublicKey(mint).toBytes()))
      throw Error('Metadata mint signature is invalid.');
    record.metadataAuthorization={kind:'mint-launch-v1',signature:encoded};
    return {record,image,imageType,banner,bannerType};
  }
  let signature;
  try { signature = bs58.decode(String(input.signature || '')); } catch { throw new Error('Metadata wallet signature is invalid.'); }
  if (!nacl.sign.detached.verify(new TextEncoder().encode(metadataStatement(record)), signature, new PublicKey(creatorWallet).toBytes())) throw new Error('Metadata wallet signature is invalid.');
  return { record, image, imageType, banner, bannerType };
}

// Missing origin identifies records created before configurable hosting. Their
// immutable public URLs must not change when a deployment changes its origin.
export function metadataRecordOrigin(record) {
  return normalizeDevnetMetadataOrigin(record?.metadataOrigin || LEGACY_DEVNET_METADATA_ORIGIN);
}

export function publicMetadata(record, origin = metadataRecordOrigin(record)) {
  origin = normalizeDevnetMetadataOrigin(origin);
  return {
    name: record.name,
    symbol: record.symbol,
    description: record.description || (record.cluster==='mainnet-beta' ? 'Token launched on richpad.fun.' : 'Devnet test token launched on richpad.fun. Devnet assets have no intended monetary value.'),
    image: record.pinnedMetadata?.image || (record.imageSha256 ? devnetImageUri(record.mint, origin) : `${origin}/default.svg`),
    ...(record.bannerSha256 ? { banner: record.pinnedMetadata?.banner || devnetBannerUri(record.mint, origin) } : {}),
    ...(record.website ? { external_url: record.website, website: record.website } : {}),
    ...(record.x ? { twitter: record.x } : {}),
    ...(record.telegram ? { telegram: record.telegram } : {}),
    ...(record.discord ? { discord: record.discord } : {}),
    ...(record.tagline ? { tagline: record.tagline } : {}),
    ...(record.roadmap ? { roadmap: record.roadmap } : {}),
  };
}
