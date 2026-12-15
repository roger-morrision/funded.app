import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPhysicalArchive,checkToolVersions} from '../scripts/verify-devnet-custody-physical.mjs';
import {checkPhysicalTarget,checkCatalogParity,parseBackupReceipt} from './helpers/w8-custody-physical-fixture.mjs';

const files=['scripts/security-tests.mjs','config/devnet-custody-native-tests.json','tests/native-linux/custody-physical-restore.test.mjs',
 'tests/helpers/w8-custody-physical-fixture.mjs','tmp/devnet-approved-program-20261214/program-data.bin'];
test('physical restore accepts only the scoped archive and the four pinned PostgreSQL utilities',()=>{
 checkPhysicalArchive(files);
 for(const path of ['../other','/absolute','a/../b','nested\\file','C:/host','./alias','a//b','node_modules/x','tmp/other','sensitive.env',files[0]]){
  assert.throws(()=>checkPhysicalArchive([...files,path]),path);
 }
 assert.throws(()=>checkPhysicalArchive(files.slice(1)));
 const versions=['postgres','pg_basebackup','pg_verifybackup','pg_waldump'].map(name=>name+' (PostgreSQL) 17.12');
 checkToolVersions(versions);
 for(const values of [versions.slice(1),[...versions,versions[0]],versions.map(s=>s.replace('17.12','17.11')),[...versions.slice(0,3),versions[1]]]){
  assert.throws(()=>checkToolVersions(values));
 }
});
test('physical restore cannot mistake the source, a standby or an unverified directory for the restored server',()=>{
 const facts={directory:'/var/lib/postgresql/data/w8-restored',sockets:'/tmp/pgsocket/w8-restored',listen:'',recovery:false,version:170012};
 checkPhysicalTarget(facts);
 for(const change of [{directory:'/var/lib/postgresql/data'},{directory:facts.directory+'/..'},{sockets:'/tmp/pgsocket'},{listen:'localhost'},{recovery:true},{version:170011}]){
  assert.throws(()=>checkPhysicalTarget({...facts,...change}));
 }
 const hash='a'.repeat(64),receipt='verified-v1 '+hash+'\n';
 assert.equal(parseBackupReceipt(receipt),hash);
 for(const value of ['','verified-v1','verified-v1 '+hash,receipt+'extra',receipt+receipt,receipt.toUpperCase(),'unverified '+hash+'\n'])assert.throws(()=>parseBackupReceipt(value));
});
test('physical restore stops on a bounded sidecar failure and reports only its fixed phase and nonzero exit code',async()=>{
 const {refuseBackupFailure}=await import('./helpers/w8-custody-physical-fixture.mjs');
 for(const phase of ['PREPARE','WAITING','COPYING','VERIFYING','STARTING']){
  for(const status of [1,127,255]){
   assert.throws(()=>refuseBackupFailure('failed-v1 '+phase+' '+status+'\n'),{code:'W8_'+phase+'_'+status});
  }
 }
 for(const value of ['','failed-v1 COPYING 0\n','failed-v1 VERIFYING 256\n','failed-v1 UNKNOWN 1\n',
  'failed-v1 COPYING 01\n','failed-v1 COPYING 1','failed-v1 VERIFYING 1\nextra','failed-v1 STARTING 1\n'.repeat(2)]){
  assert.throws(()=>refuseBackupFailure(value),{code:'W8_INVALID_FAILURE',message:'Invalid backup failure signal.'});
 }
});
test('physical restore detects changed database identity, role grants, schema and sequence state even when rows match',()=>{
 const catalog={database:[{oid:11,system:'1234'}],roles:[{oid:10}],memberships:[],schemas:[{}],relations:[{acl:'owner'}],columns:[{}],constraints:[{}],triggers:[{}],routines:[{}],defaults:[],
  sequences:[{schema:'w8_probe',name:'restore_seq',oid:43,acl:'read',last_value:'41',is_called:true}]};
 checkCatalogParity(catalog,structuredClone(catalog));
 for(const mutate of [c=>c.database[0].system='9999',c=>c.roles[0].oid++,c=>c.memberships.push({roleid:10}),c=>c.relations[0].acl='public',
  c=>c.columns.pop(),c=>c.triggers.pop(),c=>c.sequences[0].last_value='42',c=>c.sequences[0].is_called=false,c=>c.sequences[0].acl='owner',c=>c.sequences[0].oid++]){
  const copy=structuredClone(catalog);mutate(copy);assert.throws(()=>checkCatalogParity(catalog,copy));
 }
 const missing={...catalog,sequences:[]};assert.throws(()=>checkCatalogParity(missing,missing));
});
