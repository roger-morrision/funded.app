// Run inside one proposed service with its exact read-only mounts. Inspect role
// file metadata and access only. Do not load a private key or start a listener.
import assert from 'node:assert/strict';
import {accessSync,constants,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {loadDevnetGenerationPolicy,devnetGenerationConfigurationDigest,
  assertDevnetGenerationEffectiveConfig,assertDevnetGenerationResidentEffectiveConfig,
  assertDevnetGenerationPriceEffectiveConfig} from '../../server/devnet-generation-policy.mjs';

function requireFile(path,minimum){
  const stat=lstatSync(path);
  assert(path.startsWith('/run/devnet-private/')&&stat.isFile()&&realpathSync(path)===path&&stat.uid===0&&stat.nlink===1
    &&(stat.mode&0o777)===0o400&&stat.size>=minimum&&stat.size<=16384);
  accessSync(path,constants.R_OK);
  const owner=readFileSync('/proc/self/mountinfo','utf8').split('\n').map(row=>row.split(' '))
    .filter(row=>row[4]&&(path===row[4]||path.startsWith(row[4]+'/'))).sort((a,b)=>b[4].length-a[4].length)[0];
  assert(owner?.[5]?.split(',').includes('ro'));
}
try{
  const name=process.argv[2],env=process.env;
  assert(process.argv.length===3&&process.getuid()===0&&env.NODE_ENV==='production');
  assert(/^[0-9a-f]{64}$/.test(env.FUNDED_DEVNET_SOURCE_SHA256));
  const policy=await loadDevnetGenerationPolicy();
  assert(policy?.generation?.generationId==='fd-devnet-candidate-20261215');
  if(name==='operator'){
    assert.equal(env.FUNDED_DEVNET_GENERATION_OPERATOR,'true');
    assert.equal(devnetGenerationConfigurationDigest(env),policy.runtimeRelease.operatorConfigurationSha256);
  }else{
    const check={app:assertDevnetGenerationEffectiveConfig,primary:assertDevnetGenerationResidentEffectiveConfig,price:assertDevnetGenerationPriceEffectiveConfig}[name];
    assert(check);check(policy,env);
  }
  const references=Object.entries(env).filter(([key,value])=>key.endsWith('_FILE')&&value.startsWith('/run/devnet-private/'));
  assert.equal(references.length,{operator:1,app:2,primary:7,price:3}[name]);
  requireFile('/run/devnet-private/component.env',128);
  for(const [key,path] of references)requireFile(path,key.endsWith('_KEY_FILE')?64:32);
  const ledgerMount=readFileSync('/proc/self/mountinfo','utf8').split('\n').map(line=>line.split(' ')).find(row=>row[4]==='/ledger');
  const write=name==='primary'||name==='operator';
  assert(ledgerMount?.[5].split(',').includes(write?'rw':'ro'));
  accessSync('/ledger',write?constants.W_OK:constants.R_OK);
  console.log(JSON.stringify({component:name,references:references.length,writer:write,effectivePinMatched:true,roleKeyBytesRead:false,transportAllowed:false}));
}catch{console.error('Candidate mount or effective configuration differs.');process.exitCode=1;}
