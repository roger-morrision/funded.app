#!/usr/bin/env node
'use strict';
// Offline conservative lexical census. It never imports repository modules or
// executes a discovered script. References/verification matches are retained so
// an ambiguous match must be reviewed instead of silently discarded.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const EXCLUDED=new Set(['tests','tmp','node_modules','dist','models','archives','.git','.codegraph','.superpowers']);
const OPERATIONS=/sendRawTransaction|sendAndConfirmTransaction|signAndSendTransaction|sendTransaction|signTransaction\s*\(|partialSign\s*\(|sign\.detached(?:\.verify)?|\.sign\s*\(|remoteSign\s*\(|signAllTransactions\s*\(|signMessage\s*\(|sendAndConfirmSigned\s*\(|\/sign(?=[`'"/])/g;
const CLASSES=new Set(['wallet-only','fixed-private-custody','read-only','selected-refused','unsupported-unverified']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const excluded=name=>EXCLUDED.has(name)||/^dist-/.test(name)||name.startsWith('.');
function walkFiles(root,relative=''){
 const result=[];for(const entry of fs.readdirSync(path.join(root,relative),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  const file=path.posix.join(relative,entry.name);
  if(excluded(entry.name))continue;
  if(entry.isSymbolicLink())throw Error('Unreviewed symlink in census scope: '+file);
  if(entry.isDirectory()){if(!EXCLUDED.has(entry.name)&&!entry.name.startsWith('.'))result.push(...walkFiles(root,file));}
  else if(/\.(?:mjs|js)$/.test(entry.name))result.push(file);
 }return result;
}
function files(root){
 // Git omits ignored checkout overlays while retaining tracked data source and
 // new unignored writers. A nested standalone fixture must use its own walk.
 try{
  const prefix=execFileSync('git',['-C',root,'rev-parse','--show-prefix'],{stdio:['ignore','pipe','ignore']}).toString('utf8').trim();
  if(!prefix){
   const listed=execFileSync('git',['-C',root,'ls-files','--cached','--others','--exclude-standard','-z'],{stdio:['ignore','pipe','ignore']}).toString('utf8');
   return [...new Set(listed.split('\0').filter(Boolean))].filter(file=>/\.(?:mjs|js)$/.test(file)&&!file.split('/').some(excluded)).filter(file=>{
    try{return sourceStat(root,file).isFile();}
    catch(error){if(error.code==='ENOENT')return false;throw error;}
   }).sort((a,b)=>a.localeCompare(b));
  }
 }catch(error){if(error.code!=='ENOENT'&&error.status!==128)throw error;}
 return walkFiles(root);
}
function scanSites(root){
 const sites=[];for(const file of files(root)){
  const source=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n'),lines=source.split('\n');
  for(let line=0;line<lines.length;line++){
   const text=lines[line];OPERATIONS.lastIndex=0;let match;
   while((match=OPERATIONS.exec(text))){
    const operation=match[0].replace(/\s*\($/,'').replace(/^\./,'');
    const column=match.index+1;
    sites.push({id:`${file}:${line+1}:${column}:${operation}`,file,line:line+1,column,operation,source:text.trim(),sourceSha256:hash(text)});
   }
  }
 }return sites;
}
function inside(root,file){if(typeof file!=='string'||path.isAbsolute(file)||file.split(/[\\/]/).some(s=>s==='..'||s===''))throw Error('Invalid evidence path');const resolved=path.resolve(root,file);if(!resolved.startsWith(path.resolve(root)+path.sep))throw Error('Evidence escapes root');return resolved;}
function sourceStat(root,file){
 const absolute=inside(root,file);let current=path.resolve(root),stat;
 // A tracked leaf can remain ordinary after an ancestor is replaced by a link.
 // Check every descendant component before any candidate source is opened.
 for(const part of path.relative(current,absolute).split(path.sep)){
  current=path.join(current,part);stat=fs.lstatSync(current);
  if(stat.isSymbolicLink())throw Error('Unreviewed symlink in census scope: '+file);
 }
 return stat;
}
function checkCensus(root,manifest){
 if(manifest?.schemaVersion!==1||!Array.isArray(manifest.sites))throw Error('Exact census schemaVersion 1 and sites required');
 const live=scanSites(root),actual=new Map(live.map(site=>[site.id,site])),seen=new Set(),errors=[];
 const contexts=manifest.contextFiles;
 if(!contexts||typeof contexts!=='object'||Array.isArray(contexts))throw Error('Full normalized contextFiles pins required');
 const required=new Set();
 for(const entry of manifest.sites){if(entry?.file)required.add(entry.file);if(entry?.guard?.file)required.add(entry.guard.file);for(const evidence of Array.isArray(entry?.evidence)?entry.evidence:[])if(evidence?.file)required.add(evidence.file);}
 for(const file of required)if(!Object.hasOwn(contexts,file))errors.push('missing full context pin: '+file);
 for(const [file,pin]of Object.entries(contexts)){
  try{if(typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))throw Error();const source=fs.readFileSync(inside(root,file),'utf8').replace(/\r\n/g,'\n');if(hash(source)!==pin)errors.push('changed full context: '+file);}
  catch{errors.push('invalid full context pin: '+file);}
 }
 for(const entry of manifest.sites){
  if(!entry||typeof entry.id!=='string'||seen.has(entry.id)){errors.push('invalid or duplicate census site');continue;}seen.add(entry.id);
  const site=actual.get(entry.id);if(!site){errors.push('missing or changed site: '+entry.id);continue;}
  if(['file','line','column','operation','source','sourceSha256'].some(name=>entry[name]!==site[name]))errors.push('changed source: '+entry.id);
  if(!CLASSES.has(entry.classification)||typeof entry.rationale!=='string'||entry.rationale.trim().length<30||!Array.isArray(entry.callPath)||!entry.callPath.length||entry.callPath.some(s=>typeof s!=='string'||s.trim().length<8)||!Array.isArray(entry.evidence)||!entry.evidence.length)errors.push('meaningful classification/call path/evidence required: '+entry.id);
  for(const evidence of entry.evidence||[]){try{if(typeof evidence.text!=='string'||evidence.text.trim().length<8||!fs.readFileSync(inside(root,evidence.file),'utf8').replace(/\r\n/g,'\n').includes(evidence.text))throw Error();}catch{errors.push('stale or invalid evidence: '+entry.id);}}
  if(['selected-refused','fixed-private-custody'].includes(entry.classification)&&(!entry.guard||typeof entry.guard.symbol!=='string'||!entry.guard.symbol.trim()||!entry.evidence.some(e=>e.file===entry.guard.file&&e.text.includes(entry.guard.symbol))))errors.push('exact guard evidence required: '+entry.id);
 }
 for(const site of live)if(!seen.has(site.id))errors.push('uncatalogued site: '+site.id);
 return{sites:live.length,counts:Object.fromEntries([...CLASSES].map(c=>[c,manifest.sites.filter(s=>s.classification===c).length])),errors};
}
if(require.main===module){try{
 const args=process.argv.slice(2),value=flag=>{const i=args.indexOf(flag);if(i<0)return undefined;if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing '+flag+' value');return args[i+1];};
 if(args.some(a=>a.startsWith('--')&&!['--root','--manifest','--list'].includes(a)))throw Error('Unknown option');
 const root=path.resolve(value('--root')||path.join(__dirname,'..'));
 if(args.includes('--list'))process.stdout.write(JSON.stringify(scanSites(root),null,2)+'\n');
 else{const manifest=JSON.parse(fs.readFileSync(value('--manifest')||path.join(root,'config/devnet-physical-writers.json'),'utf8')),result=checkCensus(root,manifest);if(result.errors.length){process.stderr.write(result.errors.join('\n')+'\n');process.exitCode=1;}else process.stdout.write(JSON.stringify(result)+'\n');}
}catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}}
module.exports={scanSites,checkCensus};
