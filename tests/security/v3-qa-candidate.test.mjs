import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createV3QaCandidate} from '../../scripts/write-v3-qa-candidate.mjs';

async function files(t,elf){
 const root=await mkdtemp(join(tmpdir(),'funded-v3-candidate-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const source=Buffer.from('synthetic public source archive fixture');
 await writeFile(join(root,'router.so'),elf);await writeFile(join(root,'source.tar'),source);
 return{elf:join(root,'router.so'),sourceArchive:join(root,'source.tar'),source};
}

test('V3 QA candidate records exact source and bytecode hashes without release approval',async t=>{
 const elf=Buffer.concat([Buffer.from([127,69,76,70]),Buffer.alloc(60)]),input=await files(t,elf);
 const result=await createV3QaCandidate(input);
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 assert.equal(result.kind,'unreviewed-v3-qa-candidate');
 assert.equal(result.profile,'devnet-configurable');
 assert.equal(result.bytecodeSha256,hash(elf));assert.equal(result.bytecodeBytes,elf.length);
 assert.equal(result.sourceArchiveSha256,hash(input.source));
 assert.equal(result.releaseApproved,false);assert.equal(result.financialAdmission,false);
});

test('V3 QA candidate refuses ordinary text in place of compiled ELF',async t=>{
 await assert.rejects(createV3QaCandidate(await files(t,Buffer.from('not bytecode'))),/ELF/);
});
