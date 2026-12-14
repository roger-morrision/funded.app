import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const runner=()=>import('../scripts/verify-devnet-custody.mjs');

test('native custody verifier requires an explicit absolute archive and exact immutable digest',async()=>{
 const {parseDevnetCustodyOptions:parse}=await runner(),archive=resolve('tmp/qa-source.tar'),sha='a'.repeat(64);
 assert.deepEqual(parse(['--source-archive',archive,'--source-sha256',sha]),{archive,sha256:sha});
 for(const args of [[],['--source-archive','relative.tar','--source-sha256',sha],['--source-archive',archive],['--source-archive',archive,'--source-sha256',sha.toUpperCase()],['--source-archive',archive+',bad','--source-sha256',sha],['--source-archive',archive,'--source-sha256',sha,'--source-archive',archive],['--source-archive',archive,'--source-sha256',sha,'--unknown','value']])assert.throws(()=>parse(args),/archive|digest|Usage|duplicate/i);
});

test('native custody inventory refuses empty duplicate escaping or unregistered required cases',async()=>{
 const {validateDevnetCustodyInventory:check}=await runner(),valid={schemaVersion:1,files:[{path:'tests/native-linux/example.test.mjs',requiredTests:['actual native case']}]};assert.deepEqual(check(valid),valid);
 for(const value of [{schemaVersion:1,files:[]},{...valid,files:[valid.files[0],valid.files[0]]},{...valid,files:[{...valid.files[0],path:'../outside.test.mjs'}]},{...valid,files:[{...valid.files[0],requiredTests:[]}]},{...valid,files:[{...valid.files[0],requiredTests:['same','same']}]}])assert.throws(()=>check(value),/inventory|required|duplicate|native/i);
});

test('native custody cleanup requires exact UUID label image network and resource identity',async()=>{
 const {assertOwnedDevnetContainer:container,assertOwnedDevnetVolume:volume}=await runner(),runId='funded-devnet-custody-12345678-1234-4234-8234-123456789012',name=runId+'-pg',image='sha256:'+'a'.repeat(64),labels={'funded.qa':'devnet-custody','funded.run':runId};
 const actual={Name:'/'+name,Config:{Labels:labels,Image:image},HostConfig:{NetworkMode:'none'}};container(actual,{runId,name,image});
 for(const changed of [{...actual,Name:'/another'},{...actual,Config:{...actual.Config,Labels:{...labels,'funded.run':'other'}}},{...actual,Config:{...actual.Config,Image:'sha256:'+'b'.repeat(64)}},{...actual,HostConfig:{NetworkMode:'bridge'}}])assert.throws(()=>container(changed,{runId,name,image}),/cleanup|identity/i);
 volume({Name:runId+'-socket',Labels:labels},{runId,name:runId+'-socket'});assert.throws(()=>volume({Name:runId+'-socket',Labels:{}},{runId,name:runId+'-socket'}),/cleanup|identity/i);
});

test('native custody archive hash mismatch refuses before archive extraction or Docker setup',async()=>{
 const {verifyDevnetCustodyArchive:verify}=await runner(),directory=mkdtempSync(join(tmpdir(),'funded-native-verifier-')),archive=join(directory,'source.tar');writeFileSync(archive,'not a source archive');
 assert.throws(()=>verify({archive,sha256:'a'.repeat(64)}),/digest/i);assert.throws(()=>verify({archive:directory,sha256:'a'.repeat(64)}),/regular/i);
});

test('native custody archives accept only the explicit tar root marker while refusing empty and escaping members',async()=>{
 const {validateDevnetCustodyArchiveMembers:check}=await runner(),inventory={schemaVersion:1,files:[{path:'tests/native-linux/example.test.mjs',requiredTests:['case']}]},members=['./','./config/devnet-custody-native-tests.json','./scripts/security-tests.mjs','./tmp/devnet-approved-program-20261214/program-data.bin','./tests/native-linux/example.test.mjs'];
 assert(check(members,inventory).includes('tests/native-linux/example.test.mjs'));
 for(const member of ['', '../escape','/absolute','C:/drive','folder/../escape','folder\\escape'])assert.throws(()=>check([...members,member],inventory),/relative|member|archive/i);
});
