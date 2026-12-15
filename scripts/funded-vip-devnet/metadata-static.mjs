import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,lstat,readdir,mkdtemp,rename,unlink,rmdir,chmod} from 'node:fs/promises';
import {resolve,parse,relative,join,sep,dirname} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {parseSignedMetadata,publicMetadata} from '../../server/devnet-metadata.mjs';

const origin='https://funded.vip',owned=new WeakMap();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=(value,message)=>{if(!value)throw Error(message);};
const imageTypes=new Set(['image/png','image/jpeg','image/webp']);
const publicKeys=new Set(['name','symbol','description','image','banner','external_url','website','twitter','telegram','discord','tagline','roadmap']);
const frozenFiles=files=>Object.freeze(files.map(file=>Object.freeze({...file})));
function handle(manifest,manifestBytes,contents,kind){
  const value=Object.freeze({mint:manifest.mint,origin,manifestSha256:digest(manifestBytes),files:frozenFiles(manifest.files)});
  owned.set(value,{manifest,manifestBytes,contents,kind});return value;
}

// Accept JSON bytes, never a live object with caller-controlled accessors. The
// original wallet/mint signature is checked by the app's existing verifier.
export function createDevnetMetadataPacket({signedPayloadJson}){
  check(typeof signedPayloadJson==='string'||Buffer.isBuffer(signedPayloadJson),'Signed metadata JSON is required');
  const raw=Buffer.from(signedPayloadJson);check(raw.length>0&&raw.length<=1_700_000,'Signed metadata JSON exceeds its bound');
  const input=JSON.parse(raw.toString('utf8'));
  check(input&&typeof input==='object'&&!Array.isArray(input),'Signed metadata JSON is invalid');
  const {record,image,imageType,banner,bannerType}=parseSignedMetadata(input,{cluster:'devnet',atomicLaunchEnabled:true});
  check(image,'Explicit signed artwork is required for this static archive');
  const contents=new Map(),files=[];
  const add=(file,path,type,bytes)=>{contents.set(file,Buffer.from(bytes));files.push({file,path,type,bytes:bytes.length,sha256:digest(bytes)});};
  add('metadata.json',`/m/${record.mint}`,'application/json',Buffer.from(JSON.stringify(publicMetadata({...record,metadataOrigin:origin}))));
  add('image.bin',`/devnet-images/${record.mint}`,imageType,image);
  if(banner)add('banner.bin',`/devnet-banners/${record.mint}`,bannerType,banner);
  const manifest={schemaVersion:1,cluster:'devnet',origin,mint:record.mint,files};
  return handle(manifest,Buffer.from(JSON.stringify(manifest)+'\n'),contents,'created');
}

async function regularBytes(path,limit){
  const before=await lstat(path);check(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size<=limit,'Archive file is not bounded regular data');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const first=await file.stat();check(first.isFile()&&first.nlink===1&&first.dev===before.dev&&first.ino===before.ino&&first.size===before.size,'Archive file identity changed');
    const bytes=await file.readFile(),after=await file.stat();
    check(bytes.length<=limit&&first.size===bytes.length&&after.size===first.size&&after.mtimeMs===first.mtimeMs,'Archive file changed during read');return bytes;
  }finally{await file.close();}
}
async function packetDirectory(directory){
  check(typeof directory==='string'&&directory.length>0,'Archive directory is required');
  const absolute=resolve(directory),root=parse(absolute).root;
  check(absolute!==root,'Archive directory cannot be a filesystem root');
  const parts=relative(root,absolute).split(sep);let path=root;
  for(const part of parts){
    path=join(path,part);const state=await lstat(path);
    check(state.isDirectory()&&!state.isSymbolicLink(),'Archive directory cannot traverse links');
  }
  return absolute;
}
async function inventory(directory,files){
  const expected=new Set(['manifest.json',...files.map(file=>file.file)]),names=await readdir(directory);
  check(names.every(name=>expected.has(name))&&names.length===expected.size,'Unexpected archive inventory');
}
async function stagedWrite(path,bytes){
  const file=await open(path,'wx',0o644);
  try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
}
async function syncDirectory(path){
  if(process.platform==='win32')return;
  const directory=await open(path,constants.O_RDONLY);try{await directory.sync();}finally{await directory.close();}
}
export async function persistDevnetMetadataPacket({packet,directory}){
  const data=owned.get(packet);check(data?.kind==='created','A module-owned signed packet is required');
  check(typeof directory==='string'&&directory.length>0,'Archive directory is required');
  const dir=resolve(directory),parent=await packetDirectory(dirname(dir));let existing=false;
  check(dir!==parse(dir).root,'Archive directory cannot be a filesystem root');
  try{await lstat(dir);existing=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  if(existing){
    await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
    await syncDirectory(parent);return packet;
  }
  // Publish a complete nonempty directory atomically. A crash during a write
  // leaves only an isolated sibling staging directory, never a partial final
  // pathname. Concurrent publishers cannot replace a committed nonempty dir.
  const staging=await mkdtemp(join(parent,'.funded-metadata-stage-'));let installed=false;
  try{
    for(const row of data.manifest.files)await stagedWrite(join(staging,row.file),data.contents.get(row.file));
    await stagedWrite(join(staging,'manifest.json'),data.manifestBytes);
    await chmod(staging,0o755);await syncDirectory(staging);
    try{await rename(staging,dir);installed=true;}catch(error){
      if(!['EEXIST','ENOTEMPTY','EPERM'].includes(error.code))throw error;
      await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
    }
    await syncDirectory(parent);
  }finally{
    if(!installed){
      for(const name of [...data.manifest.files.map(row=>row.file),'manifest.json']){
        try{await unlink(join(staging,name));}catch(error){if(error.code!=='ENOENT')throw error;}
      }
      await rmdir(staging);
    }
  }
  await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});return packet;
}

export async function loadDevnetMetadataPacket({directory,expectedManifestSha256}){
  check(/^[a-f0-9]{64}$/.test(expectedManifestSha256??''),'An explicit manifest checksum is required');
  const dir=await packetDirectory(directory),manifestBytes=await regularBytes(join(dir,'manifest.json'),32_000);
  check(digest(manifestBytes)===expectedManifestSha256,'Archive manifest checksum mismatch');
  const manifest=JSON.parse(manifestBytes.toString('utf8'));
  check(manifest.schemaVersion===1&&manifest.cluster==='devnet'&&manifest.origin===origin,'Archive manifest identity mismatch');
  check(typeof manifest.mint==='string'&&new PublicKey(manifest.mint).toBase58()===manifest.mint,'Archive mint mismatch');
  check(Array.isArray(manifest.files)&&[2,3].includes(manifest.files.length),'Archive manifest files mismatch');
  const definitions=[['metadata.json',`/m/${manifest.mint}`],['image.bin',`/devnet-images/${manifest.mint}`],['banner.bin',`/devnet-banners/${manifest.mint}`]];
  const contents=new Map();
  for(const [index,row]of manifest.files.entries()){
    const [file,path]=definitions[index];
    check(row.file===file&&row.path===path&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=(index?600_000:32_000)
      &&/^[a-f0-9]{64}$/.test(row.sha256)&& (index?imageTypes.has(row.type):row.type==='application/json'),'Archive manifest entry mismatch');
    const bytes=await regularBytes(join(dir,file),row.bytes);
    check(bytes.length===row.bytes&&digest(bytes)===row.sha256,'Archive content checksum mismatch');contents.set(file,bytes);
  }
  await inventory(dir,manifest.files);
  const metadata=JSON.parse(contents.get('metadata.json').toString('utf8'));
  check(metadata&&typeof metadata==='object'&&!Array.isArray(metadata)&&Object.keys(metadata).every(key=>publicKeys.has(key)&&typeof metadata[key]==='string')
    &&metadata.image===origin+definitions[1][1]&&Boolean(metadata.banner)===(manifest.files.length===3)
    &&(!metadata.banner||metadata.banner===origin+definitions[2][1]),'Archive public metadata mismatch');
  return handle(manifest,manifestBytes,contents,'loaded');
}

export function createDevnetMetadataHandler(packet){
  const data=owned.get(packet);check(data?.kind==='loaded','A module-owned verified archive is required');
  const routes=new Map(data.manifest.files.map(row=>[row.path,row]));
  return(req,res)=>{
    const row=routes.get(req.url);
    if(!row){res.writeHead(404,{'content-length':'0'});res.end();return;}
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{'allow':'GET, HEAD','content-length':'0'});res.end();return;}
    res.writeHead(200,{'content-type':row.type,'content-length':String(row.bytes),'x-content-type-options':'nosniff',
      'access-control-allow-origin':'*','cache-control':'public, max-age=31536000, immutable','etag':`"${row.sha256}"`});
    res.end(req.method==='HEAD'?undefined:Buffer.from(data.contents.get(row.file)));
  };
}
