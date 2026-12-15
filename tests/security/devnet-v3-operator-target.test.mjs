import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {requireDevnetV3Program} from '../../scripts/devnet-v3-program.mjs';

const selected='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf';
test('Devnet operator tools require an explicit V3 target without generic legacy fallback',()=>{
 assert.throws(()=>requireDevnetV3Program({FUNDED_FEE_ROUTER_PROGRAM_ID:selected}),/FUNDED_V3_FEE_ROUTER_PROGRAM_ID/);
});
test('Devnet operator target selection rejects retired and foreign program identities',()=>{
 for(const value of ['61EQ3onuS2jKzjUDhXdkwKNGiG8Djss3an5vPN3vwYYa','2tRrwGFzRCDmrVY7U6dny4Ea1RqVm7cSrCYFULmK7tik','11111111111111111111111111111111'])
  assert.throws(()=>requireDevnetV3Program({FUNDED_V3_FEE_ROUTER_PROGRAM_ID:value}),/supported V3 Devnet/);
});
test('Devnet V3 target selection needs no signer or secret dependency',()=>{
 const env=new Proxy({FUNDED_V3_FEE_ROUTER_PROGRAM_ID:selected},{get(target,key){assert.equal(key,'FUNDED_V3_FEE_ROUTER_PROGRAM_ID');return target[key];}});
 assert.equal(requireDevnetV3Program(env).toBase58(),selected);
});
test('actual Devnet operator entrypoints refuse a missing V3 target before stdin or RPC',()=>{
 const root=fileURLToPath(new URL('../../',import.meta.url));
 const env=Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','TEMP','TMP'].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]]));
 for(const name of ['initialize-router.mjs','check-devnet-upgrade-authority.mjs']){
  const result=spawnSync(process.execPath,['scripts/'+name],{cwd:root,env,input:'not a keypair',encoding:'utf8',timeout:10000,windowsHide:true});
  assert.equal(result.status,1,result.stderr);assert.match(result.stderr,/FUNDED_V3_FEE_ROUTER_PROGRAM_ID/);
  assert(!result.stderr.includes('SyntaxError'),'No key input is parsed before target selection');
 }
});
