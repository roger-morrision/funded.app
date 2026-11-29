import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyConversionRestoreWitness} from '../../server/token-conversion-restore-witness.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(count=1){
  const roles=['controller','operator','price-attestation'];
  const expectedContext={programId:'synthetic-program',programDataSha256:'a'.repeat(64),policyHash:'b'.repeat(64),genesisHash:'synthetic-genesis'};
  const journals=Object.fromEntries(roles.map(role=>[role,Buffer.from(JSON.stringify({version:2,
    tokenConversionPriceJournalV1:{provisionedRole:role,attempts:count?{original:{status:'prepared'}}:{}}}))]));
  const manifestBytes=Buffer.from(JSON.stringify({schemaVersion:1,reviewedContext:expectedContext,
    journalSha256:Object.fromEntries(roles.map(role=>[role,hash(journals[role])]))}));
  return {manifestBytes,expectedManifestSha256:hash(manifestBytes),expectedContext,journals};
}
test('intact restored byte set matches an independently supplied context and witness',()=>{
  const f=fixture(),before=Object.fromEntries(Object.entries(f.journals).map(([role,bytes])=>[role,Buffer.from(bytes)]));
  assert.equal(verifyConversionRestoreWitness(f).witnessSha256,f.expectedManifestSha256);
  assert.deepEqual(f.journals,before);
});
for(const role of ['controller','operator','price-attestation'])test(`missing or older ${role} copy refuses witness admission`,()=>{
  const f=fixture();delete f.journals[role];assert.throws(()=>verifyConversionRestoreWitness(f));
  f.journals[role]=fixture(0).journals[role];assert.throws(()=>verifyConversionRestoreWitness(f));
});
test('coherent rollback including its old manifest refuses the retained newer witness',()=>{
  const latest=fixture(),old=fixture(0);
  assert.throws(()=>verifyConversionRestoreWitness({...old,expectedManifestSha256:latest.expectedManifestSha256}));
});
test('wrong context or absent independently retained digest refuses',()=>{
  const f=fixture();assert.throws(()=>verifyConversionRestoreWitness({...f,expectedContext:{...f.expectedContext,programId:'other'}}));
  assert.throws(()=>verifyConversionRestoreWitness({...f,expectedManifestSha256:null}));
});
test('role-swapped files remain invalid even with newly hashed witness bytes',()=>{
  const f=fixture();f.journals.controller=f.journals.operator;
  const m=JSON.parse(f.manifestBytes);m.journalSha256.controller=hash(f.journals.controller);
  f.manifestBytes=Buffer.from(JSON.stringify(m));f.expectedManifestSha256=hash(f.manifestBytes);
  assert.throws(()=>verifyConversionRestoreWitness(f));
});
test('actual CLI checks restored files without modifying them and rejects a stale witness',async t=>{
  const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'funded-restore-witness-'));
  t.after(async()=>{const target=await realpath(dir);assert.equal(target,resolve(dir));assert(target.startsWith(base+sep));await rm(target,{recursive:true,force:true});});
  const f=fixture(),manifest=join(dir,'manifest.json'),context=join(dir,'context.json');
  await writeFile(manifest,f.manifestBytes);await writeFile(context,JSON.stringify(f.expectedContext));
  for(const [role,bytes]of Object.entries(f.journals))await writeFile(join(dir,role+'.json'),bytes);
  const cli=fileURLToPath(new URL('../../scripts/check-conversion-restore-witness.mjs',import.meta.url));
  const run=sha=>spawnSync(process.execPath,[cli,dir,manifest,sha,context],{encoding:'utf8',timeout:10000});
  const ok=run(f.expectedManifestSha256);assert.equal(ok.status,0,ok.stderr);assert.equal(ok.stderr,'');
  assert.equal(JSON.parse(ok.stdout).witnessSha256,f.expectedManifestSha256);
  const refused=run(fixture(0).expectedManifestSha256);assert.equal(refused.status,1);assert.equal(refused.stdout,'');
  assert(!refused.stderr.includes(dir));
  for(const [role,bytes]of Object.entries(f.journals))assert.deepEqual(await readFile(join(dir,role+'.json')),bytes);
});
