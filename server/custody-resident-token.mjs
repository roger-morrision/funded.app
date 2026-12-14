// Monetary resident API authentication only; no identity token fallback.
import assert from 'node:assert/strict';
import {isAbsolute} from 'node:path';
import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs';
export function readCustodyResidentToken(env){
 const path=env.FUNDED_SIGNER_TOKEN_FILE;assert(typeof path==='string'&&isAbsolute(path),'Pinned custody API token reference required.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const before=fstatSync(fd);assert(before.isFile()&&before.size>=32&&before.size<=4096&&(before.mode&0o077)===0&&[0,process.getuid()].includes(before.uid),'Private custody token reference differs.');
  const token=readFileSync(fd,'utf8').trim(),after=fstatSync(fd);assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&token.length>=32&&!/[\r\n]/.test(token),'Custody API token changed or is invalid.');return token;
 }finally{closeSync(fd);}
}
