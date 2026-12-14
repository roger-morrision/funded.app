// Independent price peer authentication; never reuse app or identity tokens.
import assert from 'node:assert/strict';
import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs';
export function readCustodyPricePeerToken(env){
 const descriptor=env&&Object.getOwnPropertyDescriptor(env,'FUNDED_PRICE_PEER_TOKEN_FILE');
 assert(descriptor?.enumerable&&Object.hasOwn(descriptor,'value'),'Separate price peer token data reference required.');
 const path=descriptor.value;assert(typeof path==='string'&&path.startsWith('/')&&!path.includes('\\')&&!path.includes('\0')&&!path.split('/').some(p=>p==='..'||p==='.'),'Separate price peer token path required.');
 assert(process.platform==='linux','Private price peer credentials require the Linux resident.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=fstatSync(fd);assert(before.isFile()&&before.size>=32&&before.size<=4096&&(before.mode&0o077)===0&&[0,process.getuid()].includes(before.uid),'Private price peer token reference differs.');
  const token=readFileSync(fd,'utf8').trim(),after=fstatSync(fd);assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&token.length>=32&&!/[\r\n]/.test(token),'Private price peer token changed or is invalid.');return token;
 }finally{closeSync(fd);}
}
