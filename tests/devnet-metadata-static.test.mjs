import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,realpath,mkdir,copyFile,link,symlink,open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {Keypair} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {metadataStatement} from '../devnet-metadata.js';
import {publicMetadata} from '../server/devnet-metadata.mjs';
import {verifyPublishedMetadata} from '../server/metadata-publication.mjs';
import {createDevnetMetadataPacket,persistDevnetMetadataPacket,loadDevnetMetadataPacket,createDevnetMetadataHandler} from '../scripts/funded-vip-devnet/metadata-static.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=','base64');
function signedFixture({banner=false,mintAuthorization=false}={}){
  const creator=Keypair.generate(),mint=Keypair.generate();
  const record={mint:String(mint.publicKey),creatorWallet:String(creator.publicKey),name:'Static QA',symbol:'STATICQA',
    description:'Devnet QA only',tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:hash(png),
    ...(banner?{bannerSha256:hash(png)}:{})};
  const bytes=Buffer.from(metadataStatement(record));
  const authorization=mintAuthorization?{authorization:{kind:'mint-launch-v1',signature:Buffer.from(nacl.sign.detached(bytes,mint.secretKey)).toString('base64')}}
    :{signature:bs58.encode(nacl.sign.detached(bytes,creator.secretKey))};
  return {record,input:{...record,imageType:'image/png',imageBase64:png.toString('base64'),
    ...(banner?{bannerType:'image/png',bannerBase64:png.toString('base64')} : {}),...authorization,
    generationMintIntent:{signature:'PRIVATE-INTENT-NOT-FOR-PUBLICATION'},extraPrivate:{token:'PRIVATE-TOKEN-NOT-FOR-PUBLICATION'}}};
}
async function directory(t){
  const base=await realpath(tmpdir()),parent=await mkdtemp(join(base,'fd-static-metadata-'));
  t.after(async()=>{const actual=await realpath(parent);assert.equal(actual,resolve(parent));assert(actual.startsWith(base+sep));await rm(actual,{recursive:true,force:true});});
  return join(parent,'packet');
}
async function listen(t,loaded){
  const server=createServer(createDevnetMetadataHandler(loaded));server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return {server,origin:`http://127.0.0.1:${server.address().port}`};
}

test('signed Devnet metadata archives only immutable public bytes and survives independent reload',async t=>{
  const {input,record}=signedFixture({banner:true}),dir=await directory(t);
  const packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)});
  assert.equal(packet.mint,record.mint);assert.equal(packet.origin,'https://funded.vip');
  assert.equal(packet.files.length,3);assert.equal(Object.isFrozen(packet),true);
  await persistDevnetMetadataPacket({packet,directory:dir});
  const loaded=await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
  const {origin}=await listen(t,loaded);
  const json=await fetch(`${origin}/m/${record.mint}`);
  assert.equal(json.status,200);assert.deepEqual(await json.json(),publicMetadata(record,'https://funded.vip'));
  const raw=await readFile(join(dir,'metadata.json'),'utf8');
  for(const secret of ['PRIVATE','signature','creatorWallet','generationMintIntent','authorization'])assert.equal(raw.includes(secret),false);
  const image=await fetch(`${origin}/devnet-images/${record.mint}`);
  assert.equal(hash(Buffer.from(await image.arrayBuffer())),record.imageSha256);
  assert.equal((await fetch(`${origin}/devnet-banners/${record.mint}`)).status,200);
  const head=await fetch(`${origin}/m/${record.mint}`,{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal(head.headers.get('content-length'),String(Buffer.byteLength(raw)));
  assert.equal(head.headers.get('x-content-type-options'),'nosniff');assert.equal(head.headers.get('access-control-allow-origin'),'*');
  const verified=await verifyPublishedMetadata({...record,metadataOrigin:'https://funded.vip'},{fetchImpl:(url,options)=>{
    assert.equal(new URL(url).origin,'https://funded.vip');return fetch(origin+new URL(url).pathname,options);
  }});
  assert.equal(verified.verified,true);
  const restarted=await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
  const later=await listen(t,restarted);assert.deepEqual(await (await fetch(`${later.origin}/m/${record.mint}`)).json(),publicMetadata(record,'https://funded.vip'));
});

test('static export rejects tampered metadata, wrong network, copied handles and missing artwork',async t=>{
  const {input}=signedFixture();
  assert.throws(()=>createDevnetMetadataPacket({signedPayloadJson:JSON.stringify({...input,name:'Tampered'})}),/signature/i);
  assert.throws(()=>createDevnetMetadataPacket({signedPayloadJson:JSON.stringify({...input,cluster:'mainnet-beta'})}),/network/i);
  assert.throws(()=>createDevnetMetadataPacket({signedPayloadJson:JSON.stringify({...input,imageBase64:'',imageSha256:''})}),/signature|artwork/i);
  const packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)});
  await assert.rejects(persistDevnetMetadataPacket({packet:{...packet},directory:await directory(t)}),/owned/i);
  assert.throws(()=>createDevnetMetadataHandler({...packet}),/owned/i);
  const mintSigned=signedFixture({mintAuthorization:true});
  assert.equal(createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(mintSigned.input)}).mint,mintSigned.record.mint);
});

test('archive recovery tolerates orphan staging but rejects replacement, tampering and unrelated files',async t=>{
  const {input}=signedFixture(),packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)}),dir=await directory(t);
  const orphan=join(resolve(dir,'..'),'.funded-metadata-stage-orphan');await mkdir(orphan);await writeFile(join(orphan,'image.bin'),png.subarray(0,12));
  await persistDevnetMetadataPacket({packet,directory:dir});
  await persistDevnetMetadataPacket({packet,directory:dir});
  await assert.rejects(loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:'0'.repeat(64)}),/manifest/i);
  const other=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(signedFixture().input)});
  await assert.rejects(persistDevnetMetadataPacket({packet:other,directory:dir}),/immutable|mismatch/i);
  await writeFile(join(dir,'unexpected.txt'),'unrelated');
  await assert.rejects(loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256}),/unexpected|inventory/i);
  const clean=await directory(t);await persistDevnetMetadataPacket({packet,directory:clean});
  await writeFile(join(clean,'image.bin'),Buffer.from('changed'));
  await assert.rejects(loadDevnetMetadataPacket({directory:clean,expectedManifestSha256:packet.manifestSha256}),/mismatch|checksum/i);
});

test('public static handler refuses other mints, APIs, query variants and all writes',async t=>{
  const {input,record}=signedFixture(),packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)}),dir=await directory(t);
  await persistDevnetMetadataPacket({packet,directory:dir});
  const loaded=await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
  const {origin}=await listen(t,loaded);
  for(const path of ['/api/token-metadata','/manifest.json','/image.bin','/m/another',`/m/${record.mint}?secret=value`,`/m%2f${record.mint}`]){
    assert.equal((await fetch(origin+path)).status,404,path);
  }
  assert.equal((await fetch(`${origin}/m/${record.mint}`,{method:'POST',body:'no authority'})).status,405);
  assert.equal((await fetch(`${origin}/devnet-banners/${record.mint}`)).status,404);
  const backup=await directory(t);await mkdir(backup);
  for(const file of ['manifest.json',...packet.files.map(row=>row.file)])await copyFile(join(dir,file),join(backup,file));
  const restored=await loadDevnetMetadataPacket({directory:backup,expectedManifestSha256:packet.manifestSha256});
  const rehosted=await listen(t,restored);assert.equal((await fetch(`${rehosted.origin}/m/${record.mint}`)).status,200);
});

test('archive loading rejects hard-linked data and linked parent directories',async t=>{
  const packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(signedFixture().input)}),dir=await directory(t);
  await persistDevnetMetadataPacket({packet,directory:dir});
  const extra=join(resolve(dir,'..'),'image-copy');await link(join(dir,'image.bin'),extra);
  await assert.rejects(loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256}),/regular|identity/i);
  await rm(extra);
  const alias=join(resolve(dir,'..'),'linked-parent');await symlink(dir,alias,'junction');
  await assert.rejects(loadDevnetMetadataPacket({directory:alias,expectedManifestSha256:packet.manifestSha256}),/links/i);
});

test('operator CLI exports public bytes and rejects invalid or duplicated selectors',async t=>{
  const dir=await directory(t),input=join(resolve(dir,'..'),'signed-input.json');
  await writeFile(input,JSON.stringify(signedFixture().input));
  const command=resolve('scripts/funded-vip-devnet/metadata-static-cli.mjs');
  const result=spawnSync(process.execPath,[command,'export','--signed-json',input,'--directory',dir],{encoding:'utf8',timeout:10_000,windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const packet=JSON.parse(result.stdout);assert.match(packet.manifestSha256,/^[a-f0-9]{64}$/);
  assert.equal((await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256})).mint,packet.mint);
  const bad=spawnSync(process.execPath,[command,'serve','--directory',dir,'--directory',dir],{encoding:'utf8',timeout:10_000,windowsHide:true});
  assert.equal(bad.status,1);assert.equal(bad.stdout,'');assert.equal(bad.stderr.includes('PRIVATE'),false);
});

test('archive resumes after interrupted data or manifest writes without replacing committed files',async t=>{
  for(const target of ['image','manifest']){
    const packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(signedFixture().input)}),dir=await directory(t);
    const probe=await open(join(resolve(dir,'..'),'probe'),'w'),prototype=Object.getPrototypeOf(probe);await probe.close();
    const original=prototype.writeFile;let interrupted=false;
    const replacement=t.mock.method(prototype,'writeFile',async function(value,...args){
      const bytes=Buffer.from(value);
      if(!interrupted&&(target==='image'?bytes.equals(png):bytes.toString().startsWith('{"schemaVersion":1'))){
        interrupted=true;await this.write(bytes.subarray(0,Math.floor(bytes.length/2)));
        throw Object.assign(Error('Synthetic interrupted write'),{code:'ENOSPC'});
      }
      return Reflect.apply(original,this,[value,...args]);
    });
    await assert.rejects(persistDevnetMetadataPacket({packet,directory:dir}),/Synthetic interrupted write/);
    replacement.mock.restore();assert.equal(interrupted,true);
    await persistDevnetMetadataPacket({packet,directory:dir});
    const loaded=await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
    assert.equal(loaded.manifestSha256,packet.manifestSha256);
  }
});

test('a response adapter cannot mutate the verified bytes served to subsequent readers',async t=>{
  const {input,record}=signedFixture(),packet=createDevnetMetadataPacket({signedPayloadJson:JSON.stringify(input)}),dir=await directory(t);
  await persistDevnetMetadataPacket({packet,directory:dir});
  const loaded=await loadDevnetMetadataPacket({directory:dir,expectedManifestSha256:packet.manifestSha256});
  const handler=createDevnetMetadataHandler(loaded),req={method:'GET',url:`/devnet-images/${record.mint}`};
  handler(req,{writeHead(){},end(bytes){bytes.fill(0);}});
  let later;handler(req,{writeHead(){},end(bytes){later=Buffer.from(bytes);}});
  assert.equal(hash(later),record.imageSha256);
});
