import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

for(const durableFailure of [false,true])test(durableFailure?'settled FILE publication failure still refuses clean drain':'validation rejection with confirmed cleanup does not poison FILE drain',()=>{
  const script=`
    import assert from 'node:assert/strict';
    import {mkdtemp,mkdir,rm} from 'node:fs/promises';
    import {tmpdir} from 'node:os';
    import {join} from 'node:path';
    import {createAutomaticRewardFileRepository,drainAutomaticRewardTransactions} from './server/automatic-reward-file-repository.mjs';
    const directory=await mkdtemp(join(tmpdir(),'funded-drain-'));
    try{
      const path=join(directory,'ledger');
      const store=createAutomaticRewardFileRepository(path);
      await assert.rejects(store.transaction(async()=>{if(!${durableFailure})throw Error('validation');await mkdir(path);}));
      ${durableFailure?'await assert.rejects(drainAutomaticRewardTransactions(),{code:"REWARD_DURABILITY_UNCONFIRMED"});':'await drainAutomaticRewardTransactions();'}
    }finally{await rm(directory,{recursive:true,force:true});}
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:process.cwd(),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

for(const mode of ['lock-denied','archive-precondition'])test(`failed reserved archive ${mode} remains unconfirmed after settlement`,()=>{
  const script=`
    import assert from 'node:assert/strict';
    import {mkdtemp,writeFile,rm} from 'node:fs/promises';
    import {tmpdir} from 'node:os';import{join}from'node:path';
    import {createAutomaticRewardFileRepository,installAutomaticRewardStoreBoundary,reserveAutomaticRewardStoreArchive,commitAutomaticRewardStoreTransaction,drainAutomaticRewardTransactions} from './server/automatic-reward-file-repository.mjs';
    const directory=await mkdtemp(join(tmpdir(),'funded-reserved-drain-'));const path=join(directory,'ledger');
    try{
      const store=createAutomaticRewardFileRepository(path),capability=installAutomaticRewardStoreBoundary(store,()=>{});
      const slot=reserveAutomaticRewardStoreArchive(store,capability);
      if('${mode}'==='lock-denied')await writeFile(path+'.lock','retained-test-owner');
      await assert.rejects(commitAutomaticRewardStoreTransaction(store,capability,()=>{throw Error('archive precondition');},{archiveSlot:slot}));
      await assert.rejects(drainAutomaticRewardTransactions(),{code:'REWARD_DURABILITY_UNCONFIRMED'});
    }finally{await rm(directory,{recursive:true,force:true});}
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:process.cwd(),encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
