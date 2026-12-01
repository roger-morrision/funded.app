import test from 'node:test';
import assert from 'node:assert/strict';
import {developerLockConfig} from '../../server/developer-token-lock.mjs';
import {CONFIGURED_DEVNET_PROGRAM as deployed} from '../../configured-devnet-program.js';

const env={FUNDED_DEVELOPER_LOCK_PROGRAM_ID:deployed.programId,
 FUNDED_V3_FEE_ROUTER_PROGRAM_ID:deployed.programId,
 FUNDED_DEVELOPER_LOCK_PROGRAM_DATA_SHA256:deployed.programDataSha256,
 FUNDED_V3_PROGRAM_DATA_SHA256:deployed.programDataSha256};
const connection={getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'};
const evidence={account:{executable:true},sha256:deployed.programDataSha256,programData:{data:Buffer.from('verified fixture')}};

test('configured Devnet lock capabilities use the reviewed deployed manifest, not a future candidate',async()=>{
 let checked;
 const result=await developerLockConfig({connection,env,cluster:'devnet',readEvidence:async()=>evidence,
  matchesBinary:(_bytes,manifest)=>{checked=manifest;return manifest===deployed;}});
 assert.equal(result.ready,true);
 assert.equal(checked,deployed);
 assert.deepEqual(result.lockPeriodsSeconds,[300,21600,43200,86400,172800]);
});

test('an unmatched executable keeps the conservative default lock period',async()=>{
 const result=await developerLockConfig({connection,env,cluster:'devnet',readEvidence:async()=>evidence,matchesBinary:()=>false});
 assert.equal(result.ready,true);
 assert.deepEqual(result.lockPeriodsSeconds,[43200]);
});

test('unverified ProgramData never advertises selectable periods',async()=>{
 let calls=0;
 const result=await developerLockConfig({connection,env,cluster:'devnet',
  readEvidence:async()=>({...evidence,sha256:'0'.repeat(64)}),matchesBinary:()=>{calls++;return true;}});
 assert.equal(result.ready,false);
 assert.equal(calls,0);
 assert.deepEqual(result.lockPeriodsSeconds,[43200]);
});
