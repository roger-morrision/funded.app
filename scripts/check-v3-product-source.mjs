import {readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,relative,sep,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runtimeSourceFiles} from './check-source-size.mjs';

const contract='contracts/funded-fee-router/programs/funded-fee-router/src/lib.rs';
const retiredEntrypoint=/pub\s+fn\s+(initialize_mint|migrate_mint_fee_ledger|settle|settle_mint|recover_mint_wrapped_sol|repair_header)\s*\(/g;
const normalize=value=>value.replace(/\r\n/g,'\n');

async function sourcePath(root,file){
 const target=resolve(root,file),part=relative(root,target);
 if(!part||isAbsolute(part)||part==='..'||part.startsWith('..'+sep))throw Error('Source escapes root: '+file);
 let current=root;
 for(const segment of part.split(sep)){
  current=resolve(current,segment);
  if((await lstat(current)).isSymbolicLink())throw Error('Linked source path: '+file);
 }
 return target;
}

export async function checkV3ProductSource(root,policy){
 root=resolve(root);
 const errors=[],files=(await runtimeSourceFiles(root)).filter(file=>
  /\.(?:[cm]?js|[jt]sx?|rs|sql|ya?ml|py|sh|toml)$/.test(file)&&!file.split('/').some(part=>part==='tests'||part==='docs'||part.startsWith('.')));
 for(const file of files){
  if(policy.retiredPaths.includes(file))errors.push('retired product path: '+file);
  const source=normalize(await readFile(await sourcePath(root,file),'utf8'));
  for(const request of policy.retiredRequestPaths||[]){
   if(!source.includes(request))continue;
   const tombstone=policy.unavailableTombstones?.[file];
   if(!tombstone||createHash('sha256').update(source).digest('hex')!==tombstone.sha256
    ||!source.includes(tombstone.responseMarker))errors.push('retired endpoint consumer '+request+': '+file);
  }
  const found=policy.forbidden.filter(value=>source.includes(value));
  if(found.length){
   const negative=policy.negativeFixtures[file],start=negative?source.indexOf(negative.testMarker):-1;
   const pinned=negative&&createHash('sha256').update(source).digest('hex')===negative.sha256;
   for(const value of found){
    if(!(pinned&&start>=0&&source.indexOf(value)>=start))errors.push('legacy product identity '+value+': '+file);
   }
  }
  if(file===contract){
   retiredEntrypoint.lastIndex=0;
   for(const match of source.matchAll(retiredEntrypoint))errors.push('retired contract entrypoint '+match[1]+': '+file);
  }
 }
 return{files:files.length,errors};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const root=resolve('.'),policy=JSON.parse(await readFile(resolve(root,'config/v3-product-source-policy.json'),'utf8'));
  const result=await checkV3ProductSource(root,policy);
  process.stdout.write(JSON.stringify(result)+'\n');
  if(result.errors.length)process.exitCode=1;
 }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
