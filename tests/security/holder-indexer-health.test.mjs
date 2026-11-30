import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {holderIndexerHealthy} from '../../scripts/holder-indexer-health.mjs';

test('holder health preserves active-state, schema and exact freshness gates',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'holder-health-')),path=join(dir,'ledger.json'),now=Date.now();
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [version,status,age,expected] of [
    [2,'active',0,true],[1,'active',119999,true],[2,'active',120000,false],
    [2,'active',-1,false],[2,'degraded',0,false],[3,'active',0,false],
  ]) {
    await writeFile(path,JSON.stringify({version,holderIndexerStatus:{status,checkedAt:new Date(now-age).toISOString()}}));
    assert.equal(await holderIndexerHealthy(path,{now}),expected,`${version}/${status}/${age}`);
  }
  await writeFile(path,JSON.stringify({version:2,holderIndexerStatus:{status:'active',checkedAt:'invalid'}}));
  assert.equal(await holderIndexerHealthy(path,{now}),false);
});

test('missing, malformed and missing-status ledgers fail closed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'holder-health-')),path=join(dir,'ledger.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.equal(await holderIndexerHealthy(path),false);
  for(const value of ['{broken','null','{"version":2}']) {
    await writeFile(path,value);
    assert.equal(await holderIndexerHealthy(path),false);
  }
});

test('Docker health command works without RPC configuration and remains Devnet-only',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'holder-health-')),path=join(dir,'ledger.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(path,JSON.stringify({version:2,holderIndexerStatus:{status:'active',checkedAt:new Date().toISOString()}}));
  const script=fileURLToPath(new URL('../../scripts/run-holder-indexer.mjs',import.meta.url));
  const env={...process.env,AUTOMATIC_REWARD_STORE_PATH:path,SOLANA_RPC_URL:'',SOLANA_HOLDER_INDEX_RPC_URL:'',SOLANA_RPC_URL_FILE:''};
  for(const [cluster,expected] of [['devnet',0],['mainnet-beta',1]]) {
    const result=spawnSync(process.execPath,[script,'--health'],{env:{...env,SOLANA_CLUSTER:cluster},timeout:10000});
    assert.equal(result.status,expected,result.stderr?.toString());
  }
});
