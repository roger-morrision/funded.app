// Identity transport authentication only. Monetary signer tokens are never read.
import assert from 'node:assert/strict';
import {constants,openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
export function readWalletIdentityToken(env){
 const path=env.FUNDED_WALLET_IDENTITY_TOKEN_FILE;
 assert(typeof path==='string'&&isAbsolute(path),'Pinned wallet identity token reference required.');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=fstatSync(fd);assert(before.isFile()&&before.size>=32&&before.size<=4096&&(before.mode&0o077)===0&&[0,process.getuid()].includes(before.uid),'Private identity token reference differs.');
  const token=readFileSync(fd,'utf8').trim(),after=fstatSync(fd);
  assert(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&token.length>=32&&!/[\r\n]/.test(token),'Identity token changed or is invalid.');return token;
 }finally{closeSync(fd);}
}
