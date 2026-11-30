import fs from 'node:fs';
import {join,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

function fingerprint(path){
  const rows=[];
  const visit=current=>{
    const stat=fs.lstatSync(current);if(stat.isSymbolicLink())throw Error('Linked release input is not supported.');
    if(stat.isDirectory())for(const name of fs.readdirSync(current).sort())visit(join(current,name));
    else rows.push([relative(path,current),createHash('sha256').update(fs.readFileSync(current)).digest('hex')]);
  };
  visit(path);return rows;
}
function runtime(config,name){
  const service=structuredClone(config.services[name]);
  delete service.image;delete service.environment.FUNDED_BUILD_ID;
  for(const key of ['org.opencontainers.image.revision','vip.funded.frontend.revision','vip.funded.frontend.digest'])delete service.labels?.[key];
  for(const mount of service.volumes||[])if(mount.type==='bind')mount.source=mount.target==='/app/dist'?'reviewed-frontend':fingerprint(mount.source);
  const secrets=Object.fromEntries((service.secrets||[]).map(row=>{
    const key=typeof row==='string'?row:row.source;return[key,config.secrets?.[key]];
  }));
  const configs=Object.fromEntries((service.configs||[]).map(row=>{
    const key=typeof row==='string'?row:row.source,value=structuredClone(config.configs?.[key]);
    if(value?.file)value.file=fingerprint(value.file);return[key,value];
  }));
  const volumes=Object.fromEntries((service.volumes||[]).filter(row=>row.type==='volume').map(row=>[row.source,config.volumes?.[row.source]]));
  const networks=Object.fromEntries(Object.keys(service.networks||{}).map(key=>[key,config.networks?.[key]]));
  return{service,secrets,configs,volumes,networks};
}
export function assertReleaseRuntimeEquivalent(before,after,names){
  for(const name of names)if(!isDeepStrictEqual(runtime(before,name),runtime(after,name)))
    throw Error(`Pending replacement changes runtime configuration for ${name}.`);
}
