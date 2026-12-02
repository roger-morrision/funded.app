import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {Keypair,PublicKey} from '@solana/web3.js';
import {inspectUpgradeability} from '../../scripts/program-upgradeability.mjs';

const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

function evidenceFor(upgradeAuthority){
  const programId=Keypair.generate().publicKey;
  const address=PublicKey.findProgramAddressSync([programId.toBuffer()],loader)[0];
  const data=Buffer.alloc(45);data.writeUInt32LE(3,0);
  if(upgradeAuthority){data[12]=1;upgradeAuthority.toBuffer().copy(data,13);}
  const program=Buffer.alloc(36);program.writeUInt32LE(2,0);address.toBuffer().copy(program,4);
  return {programId:programId.toBase58(),evidence:{account:{executable:true,owner:loader,data:program},
    programData:{executable:false,owner:loader,data},programDataAddress:address.toBase58(),sha256:'0'.repeat(64)}};
}

// Policy: every deployed program must stay upgradeable. Pause, rotation and
// guard recovery depend on a live upgrade authority (audit F-05).
test('a program whose upgrade authority was renounced is reported as blocked',()=>{
  const {programId,evidence}=evidenceFor(null);
  const result=inspectUpgradeability(evidence,{programId});
  assert.equal(result.status,'blocked');
  assert.equal(result.checks.retainedUpgradeAuthority,false);
});

test('a program with a retained upgrade authority passes the retention check',()=>{
  const authority=Keypair.generate().publicKey,{programId,evidence}=evidenceFor(authority);
  const result=inspectUpgradeability(evidence,{programId,authority:authority.toBase58()});
  assert.equal(result.checks.retainedUpgradeAuthority,true);
  assert.equal(result.checks.approvedUpgradeAuthority,true);
});

test('no repository script finalizes a program or removes its upgrade authority',()=>{
  const offenders=[];
  const walk=dir=>{for(const name of readdirSync(dir)){
    const path=join(dir,name),info=statSync(path);
    if(info.isDirectory()){if(!['node_modules','.git'].includes(name))walk(path);continue;}
    if(!/\.(mjs|js|py|sh|ps1)$/.test(name))continue;
    const text=readFileSync(path,'utf8');
    if(/--final\b/.test(text)||/--new-upgrade-authority\s+(none|null)/i.test(text))offenders.push(path);
  }};
  walk('scripts');walk('server');
  assert.deepEqual(offenders,[]);
});
