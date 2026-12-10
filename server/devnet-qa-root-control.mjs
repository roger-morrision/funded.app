// Root-owned PUBLIC control observations only. No PG, FILE or native-proof brand.
import*as fs from'node:fs';
import{dirname}from'node:path';
import{createHash}from'node:crypto';
const DIR='/run/funded-devnet-qa',GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',MINT='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';
const QA_ROLES=Object.freeze(['qa-source-metadata','qa-buyback-parent','qa-buyback-crash','qa-buyback-timeout','qa-buyback-recovery','qa-buyback-duplicate']);
const qaCommandHash=role=>sha(Buffer.from(['/usr/local/bin/node','/app/scripts/devnet-e2e/qa-source-inert-v5.mjs','--role',role,''].join('\0')));
const REQUIRED=Object.freeze([
 "scripts/devnet-e2e/buyback-worker-child.mjs",
 "scripts/devnet-e2e/buyback-worker-probe.mjs",
 "scripts/devnet-e2e/qa-buyback-original-v4.mjs",
 "scripts/devnet-e2e/qa-source-inert-v5.mjs",
 "scripts/devnet-e2e/qa-source-metadata-session-v5.mjs",
 "scripts/devnet-e2e/qa-source-owner-v4.mjs",
 "scripts/devnet-e2e/qa-source-probe-session-v5.mjs",
 "scripts/devnet-qa-source-fence.mjs",
 "server/agency-execution-journal.mjs",
 "server/automatic-reward-chain.mjs",
 "server/automatic-reward-file-repository.mjs",
 "server/automatic-reward-store.mjs",
 "server/collection-transaction.mjs",
 "server/devnet-qa-automation-quiescence-v4.mjs",
 "server/devnet-qa-direct-actor-gate-v4.mjs",
 "server/devnet-qa-reward-file-guard-v4.mjs",
 "server/devnet-qa-reward-file-native-policy-v4.mjs",
 "server/devnet-qa-reward-file-quiescence.mjs",
 "server/devnet-qa-root-control.mjs",
 "server/devnet-qa-settlement-original-v4.mjs",
 "server/devnet-qa-source-actor-state-v4.mjs",
 "server/devnet-qa-source-actors-v4.mjs",
 "server/devnet-qa-source-admission.mjs",
 "server/devnet-qa-source-composite-v4.mjs",
 "server/devnet-qa-source-contract-v4.mjs",
 "server/devnet-qa-source-fence.mjs",
 "server/devnet-qa-source-history-v4.mjs",
 "server/devnet-qa-source-http-gate.mjs",
 "server/devnet-qa-source-physical-v4.mjs",
 "server/devnet-qa-source-postgres.mjs",
 "server/devnet-qa-source-request-v4.mjs",
 "server/devnet-qa-x-quiescence.mjs",
 "server/fee-router-service.mjs",
 "server/reward-bitmap-journal.mjs",
 "server/reward-expiry-journal.mjs",
 "server/reward-finalized-send.mjs",
 "server/reward-payout-journal.mjs",
 "server/reward-rent.mjs",
 "server/routes/admin.mjs",
 "server/routes/keeper-collection.mjs",
 "server/routes/v3-buyback.mjs",
 "server/routes/v3-creator-settlement.mjs",
 "server/routes/v3-routes.mjs",
 "server/v3-claim-automation.mjs",
 "server/x-wallet-chain-actions.mjs",
 "server/x-wallet-reward-transport.mjs"
]);
const ENV=['FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED','FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR','FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256','SOLANA_CLUSTER','FUNDED_BUILD_ID','FUNDED_V3_FEE_ROUTER_PROGRAM_ID','FUNDED_V3_PROGRAM_DATA_SHA256','FUNDED_DEVNET_QA_SOURCE_AUTHORITY','FUNDED_DEVNET_QA_SOURCE_KEEPER','FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256','FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256'];
const handles=new WeakMap();let configured=null,off=false;
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const sha=v=>createHash('sha256').update(Buffer.isBuffer(v)||typeof v==='string'?v:JSON.stringify(canonical(v))).digest('hex');
const hex=(v,n=64)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v),plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
function refuse(reason){throw Object.assign(Error('QA root control refused: '+reason),{code:'QA_ROOT_CONTROL_REFUSED',reason});}
function check(ok,reason){if(!ok)refuse(reason);}
function exact(v,keys,reason='SCHEMA'){check(plain(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(','),reason);}
function frozen(v){if(v&&typeof v==='object'){Object.values(v).forEach(frozen);Object.freeze(v);}return v;}
const copy=v=>structuredClone(v),envFingerprint=env=>sha(Object.fromEntries(ENV.map(k=>[k,env[k]??null])));
function deployment(env){return{genesisHash:GENESIS,programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,programDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256,authority:env.FUNDED_DEVNET_QA_SOURCE_AUTHORITY,keeper:env.FUNDED_DEVNET_QA_SOURCE_KEEPER,rewardFilePathSha256:env.FUNDED_DEVNET_QA_REWARD_FILE_PATH_SHA256,databaseSha256:env.FUNDED_DEVNET_QA_SOURCE_FENCE_DATABASE_SHA256};}
function staticEnv(env){check(env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_SHA256===undefined&&env.FUNDED_DEVNET_QA_SOURCE_FENCE_MANIFEST_FILE===undefined,'LEGACY_OVERRIDE');check(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED==='true'&&env.SOLANA_CLUSTER==='devnet','DEVNET_ONLY');check(env.FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR===DIR&&hex(env.FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256)&&hex(env.FUNDED_BUILD_ID,40),'STATIC_PINS');const d=deployment(env);check(['programDataSha256','rewardFilePathSha256','databaseSha256'].every(k=>hex(d[k]))&&['programId','authority','keeper'].every(k=>typeof d[k]==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(d[k]))&&new Set([d.programId,d.authority,d.keeper]).size===3,'DEPLOYMENT_PINS');return d;}
const statIdentity=s=>['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
function safeParents(path){for(let p=dirname(path);;p=dirname(p)){const s=fs.lstatSync(p,{bigint:true});check(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0n&&(s.mode&0o022n)===0n,'UNSAFE_PARENT');if(p==='/')break;}check(fs.realpathSync(path)===path,'PATH_ALIAS');}
function safeStat(s,{rootFile=false}={}){check(s.isFile()&&!s.isSymbolicLink()&&s.uid===0n&&s.nlink===1n&&(rootFile?(s.mode&0o777n)===0o444n:(s.mode&0o022n)===0n),'UNSAFE_FILE');}
function file(path,maximum,{rootFile=false}={}){
 safeParents(path);const before=fs.lstatSync(path,{bigint:true});safeStat(before,{rootFile});check(before.size>0n&&before.size<=BigInt(maximum),'FILE_BOUND');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const open=fs.fstatSync(fd,{bigint:true});safeStat(open,{rootFile});check(statIdentity(open)===statIdentity(before),'FD_CHANGED');const bytes=Buffer.alloc(Number(before.size)+1),size=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(path,{bigint:true});check(size===Number(before.size)&&statIdentity(after)===statIdentity(open)&&statIdentity(named)===statIdentity(open),'FD_CHANGED');return bytes.subarray(0,size);}finally{fs.closeSync(fd);}
}
function proc(path,maximum){const fd=fs.openSync(path,fs.constants.O_RDONLY),bytes=Buffer.alloc(maximum+1);try{let size=0,n;while(size<bytes.length&&(n=fs.readSync(fd,bytes,size,bytes.length-size,null))>0)size+=n;check(size<=maximum,'PROC_BOUND');return bytes.subarray(0,size);}finally{fs.closeSync(fd);}}
function parsed(bytes){let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{refuse('JSON');}check(bytes.equals(Buffer.from(JSON.stringify(canonical(value))+'\n')),'NONCANONICAL_BYTES');return value;}
function mount(){const text=proc('/proc/self/mountinfo',2097152).toString(),decode=s=>s.replace(/\\(040|011|012|134)/g,(_,n)=>String.fromCharCode(parseInt(n,8))),rows=text.trim().split('\n').filter(Boolean).map(line=>line.split(' ')),same=rows.filter(r=>decode(r[4]||'')===DIR);check(same.length===1&&same[0][5]?.split(',').includes('ro')&&!same[0][5]?.split(',').includes('rw')&&!rows.some(r=>decode(r[4]||'').startsWith(DIR+'/')),'READONLY_MOUNT');const d=fs.lstatSync(DIR,{bigint:true});check(d.isDirectory()&&!d.isSymbolicLink()&&d.uid===0n&&(d.mode&0o022n)===0n,'UNSAFE_DIRECTORY');}
function localBoot(){const stat=proc('/proc/self/stat',8192).toString(),end=stat.lastIndexOf(')'),pid=Number(stat.slice(0,stat.indexOf(' '))),fields=stat.slice(end+1).trim().split(/\s+/),pidNamespace=fs.readlinkSync('/proc/self/ns/pid');check(pid===process.pid&&end>0&&/^[1-9]\d*$/.test(fields[19]||'')&&/^pid:\[[1-9]\d*\]$/.test(pidNamespace),'LOCAL_BOOT');return{pid,startTicks:fields[19],pidNamespace,commandSha256:sha(proc('/proc/self/cmdline',65536))};}
function codeGo(state){const raw=file(DIR+'/code-go.json',16384,{rootFile:true});check(sha(raw)===state.env.FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256,'CODE_GO_BYTES');const g=parsed(raw);exact(g,['version','cluster','policy','build','deployment','sourceFiles','writerServices']);check(g.version===1&&g.cluster==='devnet'&&g.policy==='root-files-v1'&&g.build===state.env.FUNDED_BUILD_ID,'CODE_GO_POLICY');exact(g.deployment,Object.keys(state.deployment));check(sha(g.deployment)===sha(state.deployment),'CODE_GO_DEPLOYMENT');check(Array.isArray(g.sourceFiles)&&g.sourceFiles.length<=64&&g.sourceFiles.length===REQUIRED.length,'REQUIRED_SOURCES');check(g.sourceFiles.map(r=>r.path).sort().join(',')===REQUIRED.join(','),'REQUIRED_SOURCES');let size=0;for(const row of g.sourceFiles){exact(row,['path','sha256']);check(hex(row.sha256),'SOURCE_HASH');const b=file('/app/'+row.path,40960);size+=b.length;check(size<=2097152&&sha(b)===row.sha256,'SOURCE_BYTES');}check(Array.isArray(g.writerServices)&&g.writerServices.length>0&&g.writerServices.length<=16&&new Set(g.writerServices.map(r=>r.service)).size===g.writerServices.length,'WRITER_SET');for(const r of g.writerServices){exact(r,['service','commandSha256']);check(typeof r.service==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(r.service)&&hex(r.commandSha256),'WRITER_SET');}const qa=g.writerServices.filter(r=>r.service.startsWith('qa-'));check(qa.length===0||qa.length===QA_ROLES.length&&QA_ROLES.every(role=>qa.some(r=>r.service===role&&r.commandSha256===qaCommandHash(role))),'QA_ROLE_SET');check(g.writerServices.some(r=>r.service==='app'),'WRITER_SET');return{g,raw};}
function manifest(raw,control,g){const m=parsed(raw);exact(m,['descriptor','capabilityHash']);const d=m.descriptor;exact(d,['version','cluster','caseId','mint','build','image','appId','leaseId','leaseDigest','issuedAt','deadlineAt','caps','roles','deployment']);check(d.version===1&&d.cluster==='devnet'&&d.mint===MINT&&d.build===g.build&&hex(d.caseId,16)&&hex(d.appId)&&hex(d.leaseId,32)&&hex(d.leaseDigest)&&hex(m.capabilityHash)&&/^sha256:[a-f0-9]{64}$/.test(d.image),'MANIFEST_IDENTITY');const expected={cluster:'devnet',...Object.fromEntries(Object.entries(g.deployment).filter(([k])=>k!=='databaseSha256'))};check(sha(d.deployment)===sha(expected),'MANIFEST_DEPLOYMENT');check(sha(d.caps)===sha({buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285}),'MANIFEST_CAPS');const at=Date.parse(d.issuedAt),end=Date.parse(d.deadlineAt);check(Number.isFinite(at)&&new Date(at).toISOString()===d.issuedAt&&new Date(end).toISOString()===d.deadlineAt&&end-at===285000,'MANIFEST_TIME');check(sha(raw)===control.manifestSha256&&sha(m)===control.manifestHash&&control.manifestFile==='manifest-'+d.caseId+'-'+sha(raw)+'.json','MANIFEST_BYTES');return m;}
function inventory(c,m,g,local){
 check(Array.isArray(c.bootInventory)&&c.bootInventory.length===g.writerServices.length,'BOOT_INVENTORY');const services=new Set(),ids=new Set(),processes=new Set(),app=c.bootInventory.find(r=>r?.service==='app');check(app?.containerId===m.descriptor.appId&&sha(app)===c.bootId,'BOOT_IDENTITY');
 for(const r of c.bootInventory){exact(r,['service','containerId','image','pid','startTicks','pidNamespace','commandSha256']);const processKey=r.pidNamespace+':'+r.pid+':'+r.startTicks;check(!services.has(r.service)&&!processes.has(processKey)&&hex(r.containerId)&&r.image===m.descriptor.image&&Number.isSafeInteger(r.pid)&&r.pid>0&&/^[1-9]\d*$/.test(r.startTicks)&&/^pid:\[[1-9]\d*\]$/.test(r.pidNamespace)&&g.writerServices.some(v=>v.service===r.service&&v.commandSha256===r.commandSha256),'BOOT_INVENTORY');
  if(QA_ROLES.includes(r.service))check(r.containerId===app.containerId&&r.image===app.image&&r.pidNamespace===app.pidNamespace&&r.commandSha256===qaCommandHash(r.service),'QA_PROCESS_SLOT');else{check(!ids.has(r.containerId),'WRITER_CONTAINER');ids.add(r.containerId);}services.add(r.service);processes.add(processKey);
 }
 check(c.bootInventory.filter(r=>Object.entries(local).every(([k,v])=>r[k]===v)).length===1,'BOOT_IDENTITY');
}
function observe(state){
 check(envFingerprint(state.env)===state.envHash,'STATIC_ENV_CHANGED');check(!state.poison,'QUARANTINED');staticEnv(state.env);mount();const{g,raw:codeRaw}=codeGo(state);let raw;
 try{raw=file(DIR+'/control.json',8192,{rootFile:true});}catch(e){if(e.code==='ENOENT'&&!state.seenIdentity)return frozen({version:1,phase:'STANDBY',bootId:null,codeGoSha256:sha(codeRaw),manifest:null,manifestHash:null,manifestSha256:null,identityHash:null,deployment:copy(g.deployment)});throw e;}
 const c=parsed(raw);exact(c,['version','phase','generation','codeGoSha256','bootId','bootInventory','manifestFile','manifestHash','manifestSha256']);check(c.version===1&&['RESERVING','ARMED','CLOSING','CLOSED'].includes(c.phase)&&Number.isSafeInteger(c.generation)&&c.generation>0&&hex(c.bootId)&&c.codeGoSha256===sha(codeRaw)&&hex(c.manifestHash)&&hex(c.manifestSha256)&&/^manifest-[a-f0-9]{16}-[a-f0-9]{64}\.json$/.test(c.manifestFile),'CONTROL_SCHEMA');
 const m=manifest(file(DIR+'/'+c.manifestFile,32768,{rootFile:true}),c,g),local=localBoot();inventory(c,m,g,local);
 check(file(DIR+'/control.json',8192,{rootFile:true}).equals(raw)&&file(DIR+'/code-go.json',16384,{rootFile:true}).equals(codeRaw),'CONTROL_CHANGED');
 const identityHash=sha({bootId:c.bootId,inventoryHash:sha(c.bootInventory),codeGoSha256:c.codeGoSha256,manifestHash:c.manifestHash,manifestSha256:c.manifestSha256,deployment:g.deployment}),rank={RESERVING:1,ARMED:2,CLOSING:3,CLOSED:4}[c.phase];check(!state.seenIdentity||state.seenIdentity===identityHash,'CASE_REBIND');if(state.seen){check(c.generation>=state.seen.generation&&rank>=state.seen.rank,'CONTROL_ROLLBACK');if(c.generation===state.seen.generation||rank===state.seen.rank)check(sha(raw)===state.seen.rawHash,'CONTROL_REWRITE');}state.seenIdentity=identityHash;state.seen={generation:c.generation,rank,rawHash:sha(raw)};
 return frozen({version:1,phase:c.phase,bootId:c.bootId,codeGoSha256:c.codeGoSha256,manifest:m,manifestHash:c.manifestHash,manifestSha256:c.manifestSha256,identityHash,deployment:copy(g.deployment)});
}
function read(state){try{return observe(state);}catch(e){state.poison=true;if(e.code==='QA_ROOT_CONTROL_REFUSED')throw e;refuse(e.code==='ENOENT'?'CONTROL_MISSING':'IO');}}
export function requireQaRootControl(handle){check(handles.has(handle),'PRIVATE_HANDLE');return handle;}
export function getQaRootControl({env=process.env}={}){
 if(env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED!=='true'){check(!configured,'MODE_CHANGED');off=true;return null;}check(!off,'MODE_CHANGED');const d=staticEnv(env),envHash=envFingerprint(env);if(configured){check(configured.envHash===envHash,'STATIC_ENV_CHANGED');return configured.handle;}
 const state={env,envHash,deployment:d,poison:false,bound:null,seen:null,seenIdentity:null};let handle;handle=Object.freeze({
  read:()=>read(state),
  requireBound({manifestHash,mode='metadata'}={}){check(['metadata','retention'].includes(mode),'BOUND_MODE');if(mode==='retention'){check(state.bound,'NO_RETAINED_BINDING');if(manifestHash!==undefined)check(state.bound.manifestHash===manifestHash,'MANIFEST_CHANGED');return frozen(copy(state.bound));}const value=read(state);check(value.phase!=='STANDBY'&&(state.bound||['RESERVING','ARMED'].includes(value.phase)),'NOT_BOUND');if(manifestHash!==undefined)check(value.manifestHash===manifestHash,'MANIFEST_CHANGED');if(!state.bound)state.bound=value;return value;},
  requireArmed({manifestHash,identityHash}={}){check(hex(manifestHash)&&state.bound,'NOT_BOUND');const value=read(state);check(value.phase==='ARMED'&&value.manifestHash===manifestHash&&value.identityHash===state.bound.identityHash&&(identityHash===undefined||identityHash===value.identityHash),'NOT_ARMED');return value;}
 });state.handle=handle;configured=state;handles.set(handle,state);return handle;
}
