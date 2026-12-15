// Opt-in, network-none physical rehearsal. Only a trusted archived source
// and matching digest are accepted. Never use a host database, data folder,
// credentials or a Docker socket inside the test worker.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseDevnetCustodyOptions,verifyDevnetCustodyArchive,validateDevnetCustodyInventory,validateDevnetCustodyArchiveMembers,
 assertOwnedDevnetContainer,assertOwnedDevnetVolume} from './verify-devnet-custody.mjs';

const postgres='sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73';
const nodeImage='sha256:21ccf451ac269f14859897ec49ebadca097683852dbf6944ba4f9d34f9730457';
const program='tmp/devnet-approved-program-20261214/program-data.bin';
const programSha='1210b68e76dc6c4fdf27918ac34439613a72a66ab2c6d14ed11c6351fcd9eddf';
const testPath='tests/native-linux/custody-physical-restore.test.mjs';
const testName='verified physical PG17 backup preserves pending custody originals, holds, FILE, grants and sequences without authorizing the restored endpoint';
const inventory=validateDevnetCustodyInventory({schemaVersion:1,files:[{path:testPath,requiredTests:[testName]}]});
const sha=data=>createHash('sha256').update(data).digest('hex');

export function checkPhysicalArchive(names){
 validateDevnetCustodyArchiveMembers(names,inventory);
 const paths=new Set();
 for(const name of names){
  assert(typeof name==='string'&&name.length<=512&&!paths.has(name)
   &&name.split('/').every(part=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)&&part!=='node_modules')
   &&(name===program||(!/^(node_modules|tmp|vendor)\//.test(name)&&/\.(?:[cm]?js|ts|json|wasm|sql)$/.test(name))),
   'Unsafe, duplicated or unexpected physical test archive member.');
  paths.add(name);
 }
 assert(paths.has('tests/helpers/w8-custody-physical-fixture.mjs'),'Missing fixed physical test fixture.');
}
export function checkToolVersions(lines){
 assert.deepEqual(lines,['postgres','pg_basebackup','pg_verifybackup','pg_waldump'].map(tool=>tool+' (PostgreSQL) 17.12'));
}

// Neither the paths nor any commands come from the rendezvous file. The
// target container has no entrypoint that could initialize a blank cluster.
const restoreScript=[
 'set -eu','umask 077','test "$(id -u)" = 70',
 'root=/var/lib/postgresql/data; dest=/var/lib/postgresql/data/w8-restored',
 'group=/tmp/pgsocket; request=$group/w8-request; target=$group/w8-restored',
 'test "$(realpath "$root")" = "$root"; test "$(realpath "$group")" = "$group"',
 'phase=PREPARE',
 'finish() { rc=$?; trap - EXIT; if test "$rc" -ne 0; then',
 ' (set -C; printf "failed-v1 %s %s\\n" "$phase" "$rc" > "$group/w8-failing") && mv "$group/w8-failing" "$group/w8-failed" || :',
 ' fi; exit "$rc"; }',
 'trap finish EXIT',
 'grep -q " /var/lib/postgresql/data tmpfs " /proc/mounts; test -z "$(ls -A "$root")"',
 'mkdir -m 700 "$dest"; mkdir -m 700 "$target"; test "$(realpath "$dest")" = "$dest"',
 'phase=WAITING; echo W8_WAITING',
 'n=0; while ! test -f "$request"; do n=$((n+1)); test "$n" -lt 300; sleep 1; done',
 'test ! -L "$request"; test ! -s "$request"; test "$(stat -c %u "$request")" = 0',
 'test -z "$(ls -A "$dest")"; test ! -L "$dest"; test "$(realpath "$dest")" = "$dest"',
 'phase=COPYING; echo W8_COPYING; pg_basebackup -w -h "$group" -U postgres -D "$dest" -Fp -X stream -c fast --manifest-checksums=SHA256',
 'test -s "$dest/backup_manifest"; test -s "$dest/backup_label"; test "$(cat "$dest/PG_VERSION")" = 17',
 'test ! -e "$dest/recovery.signal"; test ! -e "$dest/standby.signal"',
 'phase=VERIFYING; echo W8_VERIFYING; pg_verifybackup --exit-on-error "$dest"',
 'hash=$(sha256sum "$dest/backup_manifest"); hash=${hash%% *}; test "${#hash}" = 64',
 'printf "verified-v1 %s\\n" "$hash" > "$group/w8-verifying"; mv "$group/w8-verifying" "$group/w8-verified"',
 // Keep the shell to report a failed postmaster startup as well.
 'phase=STARTING; echo W8_STARTING; postgres -D "$dest" -c listen_addresses= -c unix_socket_directories="$target"'
].join('\n');

const bootstrap=`import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {runSecurityTests} from './scripts/security-tests.mjs';
const p=readFileSync('${program}');
assert.equal(p.length,1265981);assert.equal(createHash('sha256').update(p).digest('hex'),'${programSha}');
const file='tmp/w8-only.json';writeFileSync(file,JSON.stringify(${JSON.stringify(inventory)}),{flag:'wx'});
const result=await runSecurityTests({inventory:file});
console.log(JSON.stringify(result));
if(!result.success||result.required!==1||result.requiredPassed!==1||result.counts.passed!==1||result.counts.skipped||result.counts.todo)process.exitCode=1;`;
const nodeScript='set -eu; tar -xf /source.tar -C /work; ln -s /app/node_modules /work/node_modules; cd /work; printf %s "$1" > .w8-bootstrap.mjs; exec node .w8-bootstrap.mjs';
const retainedVendor={
 'bigint-buffer/package.json':'4efce03ce159d86f016f7a20d6caa60de736be846b0b947977dd5288d73b2227',
 'bigint-buffer/dist/browser.js':'73048a31758b4332ab458b4c660a9c193da56f69a589d2286e601d317cf5613d',
 'bigint-buffer/dist/node.js':'3ce2f70ba058c54cff5b2e7ea3bf1a94b30d7c2992e9fd893e98434e29e2c8b3'
};
const docker=(args,timeout=30000)=>execFileSync('docker',args,{encoding:'utf8',timeout,windowsHide:true,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']}).trim();
const lines=text=>text.trimEnd().split(/\r?\n/);

async function rehearse(options){
 const source=verifyDevnetCustodyArchive(options),root=realpathSync('.'),vendor=join(root,'vendor');
 const runId='funded-w8-physical-'+randomUUID(),dir=join(root,'tmp');
 mkdirSync(dir,{recursive:true});assert.equal(realpathSync(dir),dir);assert.equal(realpathSync(vendor),vendor);
 const archive=join(dir,runId+'.tar'),reportPath=join(dir,runId+'.json');
 assert(!archive.includes(',')&&!vendor.includes(','));
 writeFileSync(archive,source.bytes,{flag:'wx'});
 for(const [path,hash] of Object.entries(retainedVendor)){
  const file=join(vendor,path);assert.equal(realpathSync(file),file);assert.equal(sha(readFileSync(file)),hash);
 }
 const list=flag=>lines(execFileSync('tar',[flag,archive],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024}));
 const paths=list('-tf'),details=list('-tvf');
 checkPhysicalArchive(paths);assert.equal(paths.length,details.length);assert(details.every(line=>line.startsWith('-')),'Regular source files only.');
 const labels=['--label','funded.qa=devnet-custody','--label','funded.run='+runId];
 const sourceName=runId+'-pg',target=runId+'-restored',socket=runId+'-socket',modules=runId+'-modules';
 const socketMount=['--mount','type=volume,source='+socket+',target=/tmp/pgsocket'];
 const containers=[],volumes=[],report={runId,archive,sourceSha256:source.sha256,inventory,postgres,nodeImage,network:'none',
  scope:'Disposable physical PG17 plus separately locked synthetic reward FILE',liveAcceptance:false,success:false,errors:[],cleanup:[]};
 const exists=(kind,name)=>docker([kind,'ls',...(kind==='container'?['-a']:[]),'--filter','name='+name,'--format',kind==='container'?'{{.Names}}':'{{.Name}}']).split(/\r?\n/).includes(name);
 const inspect=(kind,name)=>JSON.parse(docker([kind,'inspect',name]))[0];
 const inspectOwned=(name,image)=>{
  const row=inspect('container',name);assertOwnedDevnetContainer(row,{runId,name,image});
  assert.equal(row.Image,image);assert(/^[a-f0-9]{64}$/.test(row.Id));return row;
 };
 const launch=(name,image,args,timeout)=>{
  assert(!exists('container',name));containers.push({name,image});
  return docker(['run','--pull=never','--network','none','--name',name,...labels,...args],timeout);
 };
 let phase='pinned images';
 try{
  for(const image of [nodeImage,postgres])assert.equal(docker(['image','inspect','--format','{{.Id}}',image]),image);
  for(const name of [socket,modules]){
   phase='new volume';assert(!exists('volume',name));volumes.push(name);
   assert.equal(docker(['volume','create',...labels,name]),name);
   const row=inspect('volume',name);assertOwnedDevnetVolume(row,{runId,name});assert.equal(row.Driver,'local');assert(!Object.keys(row.Options||{}).length);
  }
  phase='disposable source';
  launch(sourceName,postgres,['-d','--tmpfs','/var/lib/postgresql/data:rw,size=512m',...socketMount,
   '-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=funded_generation_isolation_test','--entrypoint','sh',postgres,'-ec',
   'chmod 1777 /tmp/pgsocket; exec docker-entrypoint.sh postgres -c listen_addresses= -c unix_socket_directories=/var/run/postgresql,/tmp/pgsocket']);
  const sourceId=inspectOwned(sourceName,postgres).Id;
  const tools=lines(docker(['exec','--user','postgres',sourceId,'sh','-ec','postgres --version; pg_basebackup --version; pg_verifybackup --version; pg_waldump --version']));
  checkToolVersions(tools);report.tools=tools;
  docker(['exec','--user','postgres',sourceId,'sh','-ec','n=0; until test "$(cat /proc/1/comm)" = postgres && pg_isready -q -h /tmp/pgsocket -U postgres; do n=$((n+1)); test "$n" -lt 25; sleep 1; done']);
  phase='fresh restore container';
  launch(target,postgres,['-d','--read-only','--user','postgres','--tmpfs','/var/lib/postgresql/data:rw,uid=70,gid=70,mode=0700,size=512m',...socketMount,
   '--entrypoint','sh',postgres,'-ec',restoreScript]);
  const sidecar=inspectOwned(target,postgres);
  assert(sidecar.HostConfig.ReadonlyRootfs&&sidecar.Config.User==='postgres'&&sidecar.HostConfig.Tmpfs['/var/lib/postgresql/data']);
  phase='isolated node dependencies';
  const dependency=['--mount','type=volume,source='+modules+',target=/app/node_modules'];
  launch(runId+'-init',nodeImage,['--rm','--read-only',...dependency,'--entrypoint','node',nodeImage,'--version']);
  phase='single physical test';
  const output=launch(runId+'-node',nodeImage,['--rm','--read-only','--cap-add','SYS_ADMIN','--security-opt','apparmor=unconfined',
   '--tmpfs','/work:rw,nosuid,nodev,size=768m','--tmpfs','/tmp:rw,nosuid,nodev,size=256m','--tmpfs','/run:rw,nosuid,nodev,size=64m',
   '--mount','type=bind,source='+archive+',target=/source.tar,readonly','--mount',dependency[1]+',readonly',
   '--mount','type=bind,source='+vendor+',target=/app/vendor,readonly',...socketMount,
   '-e','DEVNET_GENERATION_TEST_DB_GO=disposable-network-none-unix','-e','FUNDED_QA_PHYSICAL_RESTORE=disposable-pg17-v1',
   '--entrypoint','sh',nodeImage,'-c',nodeScript,'physical-restore',bootstrap],900000);
  report.tests=JSON.parse(output);
  assert(report.tests.success&&report.tests.counts.tests===1&&report.tests.counts.passed===1&&report.tests.required===1
   &&report.tests.requiredPassed===1&&!report.tests.counts.failed&&!report.tests.counts.skipped&&!report.tests.counts.todo);
  phase='restore proof';
  const proof=JSON.parse(docker(['exec',sourceId,'cat','/tmp/pgsocket/w8-evidence']));
  assert(proof.physicalClusterVerified===true&&proof.oldAppCredentialRefused===true&&proof.relations===33&&proof.pendingOriginals===1
   &&proof.heldLamports==='12146'&&proof.reservationCount===2&&proof.sequences>=1&&proof.pitr===false&&proof.atomicCutover===false
   &&proof.financialAdmission===false&&proof.liabilityClearance===false&&proof.transportAllowed===false&&proof.signingAllowed===false);
  for(const field of ['backupManifest','catalogSha256','rewardFileSha256','witnessSha256'])assert(/^[a-f0-9]{64}$/.test(proof[field]));
  assert.equal(docker(['exec','--user','postgres',sidecar.Id,'cat','/tmp/pgsocket/w8-verified']),'verified-v1 '+proof.backupManifest);
  report.evidence=proof;report.success=true;
 }catch(error){
  if(phase==='single physical test'){
   try{report.tests=JSON.parse(String(error.stdout));}catch{}
   try{
    const sidecar=inspectOwned(target,postgres);
    report.backupStages=lines(docker(['logs','--tail','100',sidecar.Id])).filter(s=>/^W8_(WAITING|COPYING|VERIFYING|STARTING)$/.test(s));
    report.backupExit=sidecar.State.ExitCode;
   }catch{}
   try{
    const sourceId=inspectOwned(sourceName,postgres).Id;
    report.firstFailure=JSON.parse(docker(['exec',sourceId,'cat','/tmp/pgsocket/w8-failure']));
   }catch{}
  }
  report.errors.push({phase,code:error.code||error.status||'refused'});
 }finally{
  for(const {name,image} of containers.reverse()){
   try{
    if(exists('container',name)){const owned=inspectOwned(name,image);docker(['rm','-fv',owned.Id]);}
    assert(!exists('container',name));report.cleanup.push({name,confirmed:true});
   }catch{report.success=false;report.cleanup.push({name,confirmed:false});}
  }
  for(const name of volumes.reverse()){
   try{
    assert(report.cleanup.every(entry=>entry.confirmed));
    if(exists('volume',name)){assertOwnedDevnetVolume(inspect('volume',name),{runId,name});docker(['volume','rm',name]);}
    assert(!exists('volume',name));report.cleanup.push({name,confirmed:true});
   }catch{report.success=false;report.cleanup.push({name,confirmed:false});}
  }
  writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 }
 return{success:report.success,reportPath,errors:report.errors,cleanup:report.cleanup,counts:report.tests?.counts};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const result=await rehearse(parseDevnetCustodyOptions(process.argv.slice(2)));
  console.log(JSON.stringify(result));if(!result.success)process.exitCode=1;
 }catch{console.error('Physical rehearsal input or runner rejected.');process.exitCode=1;}
}
