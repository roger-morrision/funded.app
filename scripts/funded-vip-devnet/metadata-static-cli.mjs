import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createDevnetMetadataPacket,persistDevnetMetadataPacket,loadDevnetMetadataPacket,createDevnetMetadataHandler} from './metadata-static.mjs';

export async function runMetadataStatic(args){
  const [action,...selectors]=args;
  if(!['export','serve'].includes(action)||selectors.length%2)throw Error('Invalid metadata command');
  const accepted=new Set(action==='export'?['--signed-json','--directory']:['--directory','--manifest-sha256','--host','--port']),values=new Map();
  for(let index=0;index<selectors.length;index+=2){
    const name=selectors[index],value=selectors[index+1];
    if(!accepted.has(name)||values.has(name)||!value||value.startsWith('--'))throw Error('Invalid metadata selector');
    values.set(name,value);
  }
  const directory=values.get('--directory');if(!directory)throw Error('Missing metadata directory');
  if(action==='export'){
    const path=values.get('--signed-json');if(!path)throw Error('Missing signed metadata JSON');
    const before=await lstat(path);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>1_700_000)throw Error('Invalid signed metadata file');
    const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));let bytes;
    try{
      const state=await file.stat();if(state.ino!==before.ino||state.dev!==before.dev||state.size!==before.size)throw Error('Metadata file changed');
      bytes=await file.readFile();if(bytes.length!==before.size)throw Error('Metadata file changed');
    }finally{await file.close();}
    const packet=createDevnetMetadataPacket({signedPayloadJson:bytes});
    await persistDevnetMetadataPacket({packet,directory});console.log(JSON.stringify(packet));return;
  }
  const host=values.get('--host')??'127.0.0.1',portText=values.get('--port')??'8080';
  if(!['127.0.0.1','::1','0.0.0.0'].includes(host)||!/^\d{1,5}$/.test(portText)||Number(portText)>65535)throw Error('Invalid metadata listener');
  const packet=await loadDevnetMetadataPacket({directory,expectedManifestSha256:values.get('--manifest-sha256')});
  const server=createServer(createDevnetMetadataHandler(packet));
  server.listen(Number(portText),host);await once(server,'listening');
  let stopping=false;
  const stop=()=>{if(stopping)return;stopping=true;server.close();server.closeAllConnections();};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  console.log(JSON.stringify({status:'metadata-listening',host,port:server.address().port,mint:packet.mint,manifestSha256:packet.manifestSha256}));
  await once(server,'close');process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{await runMetadataStatic(process.argv.slice(2));}catch{
    // JSON parse errors can contain input snippets. No input or request body is
    // logged; the archive and the operator's original remain untouched.
    console.error('Static metadata command refused. No financial action was performed.');process.exitCode=1;
  }
}
