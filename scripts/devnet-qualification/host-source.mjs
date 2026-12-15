// Compare Git blobs and a stopped container using the same path + byte inventory.
// No code from the proposed image runs during this review.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {V3_DEVNET_FUNDED_MINT,V3_DEVNET_FUNDED_POOL} from '../../server/buyback-assets.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const excluded=new Set(['server/coin-fee-overview.mjs','server/mint-router-payout.mjs',
  'server/reward-experience.mjs','server/reward-funding-processor.mjs']);
const browser=path=>/^(?:public|src|config|styles)\//.test(path)||/^[^/]+\.(?:js|css|html|png|webp|svg|avif|jpe?g)$/.test(path)
  ||['package.json','package-lock.json','scripts/browser-source-digest.mjs','scripts/prune-build-sources.mjs'].includes(path);
const scoped=path=>browser(path)||/^(?:scripts|server|db|vendor)\//.test(path)
  ||/^[^/]+\.(?:[cm]?js|json|ts|wasm|node|sh|py)$/.test(path)||['Dockerfile','.dockerignore'].includes(path);
const valid=path=>typeof path==='string'&&path&&!/[\\\0\r\n]/.test(path)&&!path.split('/').some(p=>!p||p==='.'||p==='..');
const git=(args,input)=>execFileSync('git',['--no-replace-objects',...args],{cwd:root,input,
  maxBuffer:256*1024*1024,stdio:['pipe','pipe','pipe']});
const row=(path,bytes)=>({path,bytes:bytes.length,sha256:hash(bytes)});

export function runtimeManifest(rows){
  const seen=new Set();
  const files=rows.map(({path,bytes,sha256})=>{
    assert(valid(path)&&scoped(path)&&!seen.has(path)&&Number.isSafeInteger(bytes)&&bytes>=0&&/^[a-f0-9]{64}$/.test(sha256));
    seen.add(path);return {path,bytes,sha256};
  }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  for(const path of ['server/index.mjs','server/custody-resident-service.mjs','server/devnet-generation-operator-cli.mjs',
    'scripts/run-custody-price.mjs','scripts/devnet-qualification/host-mount-check.mjs','scripts/browser-source-digest.mjs',
    'package.json','package-lock.json','db/schema.sql','index.html'])assert(seen.has(path),'Required runtime source missing.');
  // Match browser-source-digest.mjs in the Linux build without materializing
  // a checkout with platform-specific line endings or directory separators.
  const b=createHash('sha256');
  for(const file of files)if(browser(file.path))b.update(file.path+'\0'+file.sha256+'\n');
  return {schemaVersion:1,sourceSha256:hash(JSON.stringify(files)),browserSourceSha256:b.digest('hex'),files};
}

export function workingSourceManifest(){
  const names=git(['ls-files','--cached','--others','--exclude-standard','-z']).toString().split('\0').filter(Boolean);
  const rows=[];
  for(const path of new Set(names)){
    if(!scoped(path)||excluded.has(path))continue;
    assert(valid(path));
    const file=resolve(root,path),stat=lstatSync(file,{throwIfNoEntry:false});
    if(!stat)continue;
    assert(stat.isFile()&&!stat.isSymbolicLink());
    rows.push(row(path,readFileSync(file)));
  }
  return runtimeManifest(rows);
}

export function gitSourceManifest(build){
  assert(/^[a-f0-9]{40}$/.test(build));
  assert.equal(git(['rev-parse','--verify',build+'^{commit}']).toString().trim(),build);
  assert(!git(['log','-1','--format=%s',build]).toString().startsWith('Local review snapshot of '));
  const entries=[];
  for(const record of git(['ls-tree','-r','-z','--full-tree',build]).toString().split('\0').filter(Boolean)){
    const path=record.slice(record.indexOf('\t')+1);
    if(!scoped(path)||excluded.has(path))continue;
    const [mode,kind,id]=record.slice(0,record.indexOf('\t')).split(' ');
    assert(valid(path)&&kind==='blob'&&['100644','100755'].includes(mode)&&/^[a-f0-9]{40}$/.test(id));
    entries.push({path,id});
  }
  const content=git(['cat-file','--batch'],entries.map(x=>x.id+'\n').join(''));
  let offset=0;
  const rows=entries.map(({path,id})=>{
    const end=content.indexOf(10,offset);assert(end>offset);
    const [object,kind,length]=content.toString('ascii',offset,end).split(' ');
    assert(object===id&&kind==='blob'&&/^\d+$/.test(length));
    const start=end+1;offset=start+Number(length)+1;
    assert(offset<=content.length&&content[offset-1]===10);
    return row(path,content.subarray(start,offset-1));
  });
  assert.equal(offset,content.length);
  return runtimeManifest(rows);
}

export function expectedBrowserSettings(sourceDigest,treasury){
  return {schemaVersion:1,cluster:'devnet',exploreCluster:'devnet',mainnetEnabled:false,mainnetReadOnly:false,
    readOnlyPreview:false,devWalletEnabled:false,devnetMetadataOrigin:'https://funded.vip',publicIdentity:{routerProgram:CONFIGURED_DEVNET_PROGRAM.programId,
      fundedMint:String(V3_DEVNET_FUNDED_MINT),fundedPool:String(V3_DEVNET_FUNDED_POOL),tradeFeeRecipient:treasury,tradeFeeBps:'100',apiBase:'/'},sourceDigest};
}

export function verifyCandidateImage({expected,release,image,treasury,inventory}){
  assert(image.Id===release.image&&image.Config.WorkingDir==='/app'&&image.Config.Labels?.['org.opencontainers.image.revision']===release.build);
  assert.equal(release.sourceSha256,expected.sourceSha256,'Reviewed source manifest differs.');
  const actual=runtimeManifest(inventory.files);
  assert.equal(actual.sourceSha256,expected.sourceSha256,'Image runtime path or bytes differ from the requested Git tree.');
  assert.equal(actual.browserSourceSha256,expected.browserSourceSha256);
  assert.equal(inventory.distIndex,true);
  const settings=expectedBrowserSettings(expected.browserSourceSha256,treasury);
  assert.deepEqual(inventory.settings,settings);
  assert.deepEqual(inventory.compiledMetadataOrigins,[settings.devnetMetadataOrigin],'Compiled metadata origin differs or is missing or duplicated.');
  return actual;
}

export function inspectHostImage(release,treasury){
  assert(/^sha256:[a-f0-9]{64}$/.test(release.image)&&/^[a-f0-9]{64}$/.test(release.sourceSha256));
  const expected=gitSourceManifest(release.build);
  assert.equal(release.sourceSha256,expected.sourceSha256);
  const [image]=JSON.parse(execFileSync('docker',['image','inspect',release.image],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
  const reader=fileURLToPath(new URL('./host-image-inventory.py',import.meta.url));
  const inventory=JSON.parse(execFileSync(process.platform==='win32'?'python':'python3',['-I','-B',reader,release.image],{
    encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024}));
  const manifest=verifyCandidateImage({expected,release,image,treasury,inventory});
  return {image,manifest};
}
