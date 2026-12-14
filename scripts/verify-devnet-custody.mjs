// Explicit archived-source QA only. No host keys, live RPC or deployment inputs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,statSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const nativeInventory='config/devnet-custody-native-tests.json';
const artifact='tmp/devnet-approved-program-20261214/program-data.bin';
const programHash='1210b68e76dc6c4fdf27918ac34439613a72a66ab2c6d14ed11c6351fcd9eddf';
const windowsImage='sha256:21ccf451ac269f14859897ec49ebadca097683852dbf6944ba4f9d34f9730457';
const linuxImage='node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6';
const postgresImage='sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73';
const usage='Usage: node scripts/verify-devnet-custody.mjs --source-archive <absolute trusted tar> --source-sha256 <lowercase sha256>';

export function parseDevnetCustodyOptions(args){
 assert(Array.isArray(args)&&args.length===4,usage);const values={};
 for(let n=0;n<args.length;n+=2){const key={'--source-archive':'archive','--source-sha256':'sha256'}[args[n]];assert(key&&!Object.hasOwn(values,key),'Unknown or duplicate archive argument. '+usage);values[key]=args[n+1];}
 assert(typeof values.archive==='string'&&isAbsolute(values.archive)&&!/[\0\r\n,]/.test(values.archive),'An absolute source archive path without mount separators is required.');
 assert(typeof values.sha256==='string'&&/^[a-f0-9]{64}$/.test(values.sha256),'Exact lowercase archive digest required.');return{archive:resolve(values.archive),sha256:values.sha256};
}
export function validateDevnetCustodyInventory(value){
 assert(value?.schemaVersion===1&&Array.isArray(value.files)&&value.files.length>0,'Nonempty native inventory required.');const files=new Set();
 for(const entry of value.files){assert(typeof entry.path==='string'&&/^tests\/native-linux\/[a-z0-9-]+\.test\.mjs$/.test(entry.path)&&!files.has(entry.path),'Exact unique native inventory path required.');files.add(entry.path);assert(Array.isArray(entry.requiredTests)&&entry.requiredTests.length>0&&entry.requiredTests.every(name=>typeof name==='string'&&name.trim()===name&&name.length>0)&&new Set(entry.requiredTests).size===entry.requiredTests.length,'Nonempty unique required native cases required.');}
 return value;
}
export function assertOwnedDevnetContainer(value,{runId,name,image}){
 assert(value?.Name==='/'+name&&value.Config?.Labels?.['funded.qa']==='devnet-custody'&&value.Config.Labels['funded.run']===runId&&value.Config.Image===image&&value.HostConfig?.NetworkMode==='none','Refusing cleanup: exact native container identity differs.');
}
export function assertOwnedDevnetVolume(value,{runId,name}){assert(value?.Name===name&&value.Labels?.['funded.qa']==='devnet-custody'&&value.Labels['funded.run']===runId,'Refusing cleanup: exact native volume identity differs.');}
export function verifyDevnetCustodyArchive({archive,sha256}){
 assert(statSync(archive).isFile(),'Source archive must be a regular file.');const bytes=readFileSync(archive);assert.equal(digest(bytes),sha256,'Source archive digest differs.');return{archive:realpathSync(archive),sha256,bytes};
}
export function validateDevnetCustodyArchiveMembers(names,inventory){
 const members=names.filter(name=>name!=='.'&&name!=='./').map(name=>name.replace(/^\.\//,''));
 assert(members.every(name=>name&&!name.startsWith('/')&&!/^[A-Za-z]:|\\/.test(name)&&!name.split('/').includes('..')),'Trusted source archive must use bounded relative member paths.');
 for(const required of [artifact,nativeInventory,'scripts/security-tests.mjs',...inventory.files.map(file=>file.path)])assert(members.includes(required),'Required archived native input missing: '+required);return members;
}

export async function verifyDevnetCustody(options){
 const source=verifyDevnetCustodyArchive(options),root=realpathSync('.'),inventory=validateDevnetCustodyInventory(JSON.parse(readFileSync(join(root,nativeInventory),'utf8'))),inventoryHash=digest(JSON.stringify(inventory));
 const docker=(args,extra={})=>execFileSync('docker',args,{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:64*1024*1024,...extra});
 validateDevnetCustodyArchiveMembers(execFileSync('tar',['-tf',source.archive],{encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024}).trim().split(/\r?\n/),inventory);
 const runId='funded-devnet-custody-'+randomUUID(),nodeImage=process.platform==='win32'?windowsImage:linuxImage,labels=['--label','funded.qa=devnet-custody','--label','funded.run='+runId];
 mkdirSync(join(root,'tmp'),{recursive:true});const reportPath=join(root,'tmp',runId+'.json'),logPath=join(root,'tmp',runId+'.log'),archiveCopy=join(root,'tmp',runId+'-source.tar');writeFileSync(archiveCopy,source.bytes,{flag:'wx'});
 const report={schemaVersion:1,runId,sourceArchive:source.archive,retainedArchive:archiveCopy,sourceSha256:source.sha256,inventorySha256:inventoryHash,nodeImage,postgresImage,network:'none',syntheticNative:true,liveAcceptance:false,success:false,cleanup:[],errors:[]};
 const containers=[],volumes=[],socket=runId+'-socket',modules=runId+'-modules';
 const inspect=(kind,name)=>{try{return JSON.parse(docker([kind,'inspect',name]))[0];}catch(error){if(/No such (?:object|container|volume)/i.test(String(error.stderr)))return null;throw error;}};
 try{
  for(const image of [nodeImage,postgresImage])docker(['image','inspect',image]);
  for(const name of [socket,...(process.platform==='win32'?[modules]:[])]){docker(['volume','create',...labels,name]);volumes.push(name);}
  const pg=runId+'-pg';containers.push({name:pg,image:postgresImage});
  docker(['run','-d','--name',pg,...labels,'--network','none','--tmpfs','/var/lib/postgresql/data:rw','--mount','type=volume,source='+socket+',target=/tmp/pgsocket','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=funded_generation_isolation_test','--entrypoint','sh',postgresImage,'-c','mkdir -p /tmp/pgsocket; chmod 1777 /tmp/pgsocket; exec docker-entrypoint.sh postgres -c listen_addresses= -c unix_socket_directories=/var/run/postgresql,/tmp/pgsocket']);
  let ready=false;for(let n=0;n<60;n++){try{docker(['exec',pg,'pg_isready','-h','/tmp/pgsocket','-U','postgres']);ready=true;break;}catch{await new Promise(resolve=>setTimeout(resolve,250));}}assert(ready,'Fresh native PostgreSQL did not become ready.');
  if(process.platform==='win32'){const init=runId+'-init';containers.push({name:init,image:nodeImage});docker(['run','--rm','--read-only','--name',init,...labels,'--network','none','--mount','type=volume,source='+modules+',target=/app/node_modules','--entrypoint','node',nodeImage,'--version']);}
  const dependencyMount=process.platform==='win32'?'type=volume,source='+modules+',target=/app/node_modules,readonly':'type=bind,source='+realpathSync(join(root,'node_modules'))+',target=/app/node_modules,readonly';
  const bootstrap=`import assert from 'node:assert/strict';import{readFileSync}from'node:fs';import{createHash}from'node:crypto';import{runSecurityTests}from'./scripts/security-tests.mjs';const hash=b=>createHash('sha256').update(b).digest('hex');const p=readFileSync('${artifact}');assert.equal(p.length,1265981);assert.equal(hash(p),'${programHash}');assert.equal(hash(JSON.stringify(JSON.parse(readFileSync('${nativeInventory}','utf8')))),'${inventoryHash}');const result=await runSecurityTests({inventory:'${nativeInventory}'});const success=result.success&&result.required>0&&result.counts.skipped===0&&result.counts.todo===0;console.log(JSON.stringify({...result,success,syntheticNative:true,liveAcceptance:false}));if(!success)process.exitCode=1;`;
  // A file bootstrap keeps --input-type out of node:test's inherited execArgv.
  const script='set -eu; tar -xf /source.tar -C /work; ln -s /app/node_modules /work/node_modules; cd /work; printf %s "$1" > /work/.devnet-native-bootstrap.mjs; exec node /work/.devnet-native-bootstrap.mjs';
  const node=runId+'-node';containers.push({name:node,image:nodeImage});let output;
  try{output=docker(['run','--rm','--read-only','--name',node,...labels,'--network','none','--cap-add','SYS_ADMIN','--security-opt','apparmor=unconfined','--tmpfs','/work:rw,nosuid,nodev,size=768m','--tmpfs','/tmp:rw,nosuid,nodev,size=256m','--tmpfs','/run:rw,nosuid,nodev,size=64m','--mount','type=bind,source='+archiveCopy+',target=/source.tar,readonly','--mount',dependencyMount,'--mount','type=bind,source='+join(root,'vendor')+',target=/app/vendor,readonly','--mount','type=volume,source='+socket+',target=/tmp/pgsocket','-e','DEVNET_GENERATION_TEST_DB_GO=disposable-network-none-unix','--entrypoint','sh',nodeImage,'-c',script,'devnet-native-tests',bootstrap],{timeout:900000});}
  catch(error){output=String(error.stdout||'');writeFileSync(logPath,output+String(error.stderr||''),{flag:'wx'});if(output.trim()){try{report.tests=JSON.parse(output.trim());}catch{}}throw error;}
  writeFileSync(logPath,output,{flag:'wx'});report.tests=JSON.parse(output.trim());assert(report.tests.success&&report.tests.counts.failed===0&&report.tests.counts.skipped===0&&report.tests.counts.todo===0&&report.tests.required>0&&report.tests.required===report.tests.requiredPassed,'Native required cases did not all pass.');report.success=true;
 }catch(error){report.errors.push(String(error.message));}
 finally{
  for(const target of containers.reverse()){try{const actual=inspect('container',target.name);if(actual){assertOwnedDevnetContainer(actual,{runId,...target});docker(['rm','-fv',target.name]);}report.cleanup.push({name:target.name,confirmed:true});}catch(error){report.success=false;report.errors.push(String(error.message));report.cleanup.push({name:target.name,confirmed:false});}}
  for(const name of volumes.reverse()){try{const actual=inspect('volume',name);if(actual){assertOwnedDevnetVolume(actual,{runId,name});docker(['volume','rm',name]);}report.cleanup.push({name,confirmed:true});}catch(error){report.success=false;report.errors.push(String(error.message));report.cleanup.push({name,confirmed:false});}}
  writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 }
 return{...report,reportPath,logPath};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const result=await verifyDevnetCustody(parseDevnetCustodyOptions(process.argv.slice(2)));console.log(JSON.stringify({success:result.success,reportPath:result.reportPath,logPath:result.logPath,counts:result.tests?.counts,required:result.tests?.required,requiredPassed:result.tests?.requiredPassed,errors:result.errors}));if(!result.success)process.exitCode=1;}catch(error){console.error(error.message);process.exitCode=1;}
}
