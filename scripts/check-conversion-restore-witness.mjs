import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyConversionRestoreWitness} from '../server/token-conversion-restore-witness.mjs';

const [directory,manifestPath,expectedManifestSha256,contextPath,...extra]=process.argv.slice(2);
try{
  if(!directory||!manifestPath||!expectedManifestSha256||!contextPath||extra.length)
    throw Error('Usage: node scripts/check-conversion-restore-witness.mjs RESTORED_DIRECTORY MANIFEST EXPECTED_RETAINED_SHA256 REVIEWED_CONTEXT_JSON');
  const roles=['controller','operator','price-attestation'];
  const [manifestBytes,contextBytes,...bytes]=await Promise.all([readFile(manifestPath),readFile(contextPath),
    ...roles.map(role=>readFile(join(directory,role+'.json')))]);
  const result=verifyConversionRestoreWitness({manifestBytes,expectedManifestSha256,
    expectedContext:JSON.parse(contextBytes.toString('utf8')),journals:Object.fromEntries(roles.map((role,i)=>[role,bytes[i]]))});
  process.stdout.write(JSON.stringify(result)+'\n');
}catch{
  // Do not print journal content, filesystem/custody paths or parser excerpts.
  process.stderr.write('Restore witness verification failed. No runtime preparation or signing was performed.\n');
  process.exitCode=1;
}
