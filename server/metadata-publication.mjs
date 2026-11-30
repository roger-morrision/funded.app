import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {publicMetadata, metadataRecordOrigin} from './devnet-metadata.mjs';
import {devnetLaunchMetadataUri} from '../devnet-metadata.js';
import {pinnedMetadataUri,isPinnedMetadataUri} from '../metadata-publication.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fallbackImage = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="48" fill="#111827"/><text x="128" y="160" text-anchor="middle" font-family="sans-serif" font-size="100" fill="#d7b65d">F</text></svg>');

// Bounded reads, no redirects, no cookies, and no upstream error bodies in UI.
async function publicBytes(fetchImpl, uri, mime, maxBytes) {
  const deadline=Date.now()+30_000,pinned=isPinnedMetadataUri(uri);
  let response;
  // New public pins may not be readable immediately. Bound GET retries by both
  // attempt count and elapsed time; never retry an upload or relax byte checks.
  for(let attempt=0;attempt<5;attempt++){
    const remaining=deadline-Date.now();if(remaining<=0)throw Error('Public metadata gateway timed out.');
    try{
      response=await fetchImpl(uri,{redirect:'error',credentials:'omit',cache:'no-store',
        signal:AbortSignal.timeout(Math.min(12_000,remaining))});
      if(!pinned||![404,502,503,504].includes(response.status)||attempt===4)break;
      await response.body?.cancel();
    }catch(error){
      if(!pinned||attempt===4||!['TimeoutError','AbortError','TypeError'].includes(error.name))throw error;
    }
    const delay=Math.min(1000*2**attempt,deadline-Date.now());
    if(delay<=0)throw Error('Public metadata gateway timed out.');
    await new Promise(resolve=>setTimeout(resolve,delay));
  }
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith(mime))
    throw new Error('Public metadata or image is not available in the expected format.');
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Public metadata or image exceeds its size limit.');
  const reader = response.body.getReader(); const chunks = []; let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('Public metadata or image exceeds its size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  if (!size) throw new Error('Public metadata or image is empty.');
  return Buffer.concat(chunks);
}

export async function verifyPublishedMetadata(record, {fetchImpl = fetch} = {}) {
  if(record.cluster==='mainnet-beta'&&(!isPinnedMetadataUri(record.pinnedMetadata?.uri)||!isPinnedMetadataUri(record.pinnedMetadata?.image)
    ||record.bannerSha256&&!isPinnedMetadataUri(record.pinnedMetadata?.banner)))throw new Error('Mainnet requires durable content-addressed metadata.');
  const expected = publicMetadata(record);
  // Hosted metadata is checked at the record's own origin (local Devnet, staging, richpad.fun).
  const uri = record.pinnedMetadata?.uri || devnetLaunchMetadataUri(record.mint, metadataRecordOrigin(record));
  try {
    // Run all fetches in parallel to reduce total verification latency
    const [metadata, image, banner] = await Promise.all([
      publicBytes(fetchImpl, uri, 'application/json', 32_000),
      publicBytes(fetchImpl, expected.image, 'image/', 600_000),
      record.bannerSha256 ? publicBytes(fetchImpl, expected.banner, 'image/', 600_000) : Promise.resolve(null),
    ]);

    if (!isDeepStrictEqual(JSON.parse(metadata.toString()), expected)) throw new Error('Metadata mismatch');

    const expectedImageHash = record.imageSha256 || record.pinnedMetadata?.fallbackImageSha256;
    if(record.pinnedMetadata&&!/^[a-f0-9]{64}$/.test(expectedImageHash||''))throw new Error('Pinned image checksum is missing');
    if (expectedImageHash && hash(image) !== expectedImageHash) throw new Error('Image mismatch');

    if (record.bannerSha256) {
      if (!banner) throw new Error('Banner fetch returned null');
      if (hash(banner) !== record.bannerSha256) throw new Error('Banner mismatch');
    }

    return {verified:true, uri, image:expected.image, storage:record.pinnedMetadata ? 'pinata' : 'hosted-devnet', checkedAt:new Date().toISOString()};
  } catch {
    throw new Error('Public token metadata or image could not be verified. Retry before approving a launch transaction.');
  }
}

export function createMetadataPublisher({env = process.env, fetchImpl = fetch, onPublished = async()=>{}} = {}) {
  const storage = env.METADATA_STORAGE || 'hosted-devnet';
  if (!['hosted-devnet','pinata'].includes(storage)) throw new Error('METADATA_STORAGE must be hosted-devnet or pinata.');
  return async ({record, image, imageType, banner, bannerType}) => {
    if (storage === 'hosted-devnet') {
      if(record.cluster==='mainnet-beta')throw new Error('Mainnet requires durable content-addressed metadata.');
      return record;
    }
    const jwt = String(env.PINATA_JWT || (env.PINATA_JWT_FILE ? await readFile(env.PINATA_JWT_FILE, 'utf8') : '')).trim();
    if (!jwt) throw new Error('Durable metadata storage is not configured. No launch transaction was prepared.');
    const pin = async (bytes, mime, name) => {
      const body = new FormData(); body.set('network', 'public'); body.set('cid_version', 'v1');
      body.set('name', name); body.set('file', new Blob([bytes], {type:mime}), name);
      const response = await fetchImpl('https://uploads.pinata.cloud/v3/files', {method:'POST', body,
        headers:{Authorization:`Bearer ${jwt}`}, redirect:'error', signal:AbortSignal.timeout(30_000)});
      if (!response.ok) throw new Error('Pinata upload unavailable');
      return pinnedMetadataUri((await response.json()).data?.cid);
    };
    try {
      const imageUri = await pin(image || fallbackImage, imageType || 'image/svg+xml', `${record.mint}-image`);
      const bannerUri = banner ? await pin(banner, bannerType, `${record.mint}-banner`) : null;
      const pinnedMetadata = {image:imageUri, ...(bannerUri ? {banner:bannerUri} : {}),
        ...(!image ? {fallbackImageSha256:hash(fallbackImage)} : {})};
      const pinned = {...record, pinnedMetadata};
      pinnedMetadata.uri = await pin(Buffer.from(JSON.stringify(publicMetadata(pinned))), 'application/json', `${record.mint}.json`);
      // Retain public CIDs before gateway verification, so an acceptance probe
      // can recheck an unavailable gateway without uploading the assets again.
      await onPublished(pinned);
      await verifyPublishedMetadata(pinned, {fetchImpl});
      return pinned;
    } catch {
      throw new Error('Durable metadata upload or public verification failed. Retry before approving a launch transaction.');
    }
  };
}
