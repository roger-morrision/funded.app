// Hash-only QA provenance. This produces no release or financial approval.
import assert from 'node:assert/strict';
import {readFile,realpath,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function createV3QaCandidate({elf,sourceArchive}){
 const archive=await realpath(sourceArchive);
 const [bytecode,source]=await Promise.all([readFile(elf),readFile(archive)]);
 assert(bytecode.length>=64&&bytecode.subarray(0,4).equals(Buffer.from([127,69,76,70])),'Compiled ELF input required.');
 assert(source.length>0,'Nonempty frozen source archive required.');
 const hash=value=>createHash('sha256').update(value).digest('hex');
 return{kind:'unreviewed-v3-qa-candidate',profile:'devnet-configurable',
  programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
  bytecodeBytes:bytecode.length,bytecodeSha256:hash(bytecode),sourceArchive:archive,
  sourceArchiveSha256:hash(source),releaseApproved:false,financialAdmission:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const args=process.argv.slice(2);
  assert(args.length===3,'Usage: node scripts/write-v3-qa-candidate.mjs <ELF> <frozen-source.tar> <new-output.json>');
  const candidate=await createV3QaCandidate({elf:args[0],sourceArchive:args[1]});
  await writeFile(args[2],JSON.stringify(candidate,null,2)+'\n',{flag:'wx'});
 }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
