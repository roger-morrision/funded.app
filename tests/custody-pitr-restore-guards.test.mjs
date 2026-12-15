import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,stat,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {checkWalCoverage,checkReplayPoint,withPitrCheckpointLock} from './helpers/w8-custody-pitr-fixture.mjs';

const size=16777216;
const segment=n=>'0000000100000000'+n.toString(16).padStart(8,'0').toUpperCase();
const entry=n=>({name:segment(n),size,sha256:String(n).repeat(64)});
function snapshot(){
 const before=[entry(1),entry(2),entry(3),entry(4)];
 return {timeline:1,size,start:'0/1000028',end:'0/2000000',base:[segment(1)],b:'0/300BF20',b2:'0/400AF20',
  before,after:structuredClone(before),fetched:[{name:segment(3),sha256:entry(3).sha256}]};
}
test('named PITR requires contiguous closed WAL with exact timeline, size, digests and an archived target outside the base',()=>{
 const x=snapshot();checkWalCoverage(x);
 // Feed matching pre/post lists so continuity and segment checks are
 // exercised independently of the manifest-change guard.
 for(const change of [
  v=>v.before.splice(1,1),v=>v.before.reverse(),v=>v.before.push(entry(4)),
  v=>v.before[2].name='000000020000000000000003',v=>v.before[1].size--,
  v=>v.before[0].sha256='F'.repeat(64),v=>v.base=[segment(2)],v=>v.base.push(segment(1))
 ]){
  const bad=snapshot();change(bad);bad.after=structuredClone(bad.before);assert.throws(()=>checkWalCoverage(bad));
 }
 for(const change of [
  v=>v.timeline=2,v=>v.size=1,
  v=>v.before[2].sha256='x'.repeat(64),v=>v.after[3].sha256='f'.repeat(64),v=>v.after.pop(),
  v=>v.start=v.end,v=>v.b=v.end,v=>v.b2=v.b,v=>v.b2='0/300FF20',v=>v.b2='0/5000020',
  v=>v.base.push(segment(3)),v=>v.fetched=[],v=>v.fetched[0].sha256='e'.repeat(64),
  v=>v.fetched[0].name=segment(4),v=>v.b='0/300BF20;exit',v=>v.before[0].name='../wal'
 ]){
  const bad=snapshot();change(bad);assert.throws(()=>checkWalCoverage(bad));
 }
});
test('named PITR does not accept matching LSN alone, delayed pause, wrong target, writable server or streaming replay',()=>{
 const b='0/300BF20';
 const facts={directory:'/var/lib/postgresql/data/w8-pitr',sockets:'/tmp/pgsocket/w8-pitr',listen:'',version:170012,
  recovery:true,readOnly:'on',hot:'on',paused:'paused',receiver:false,lsn:b,target:'W8_B',action:'pause',timeline:'1'};
 checkReplayPoint(facts,b);
 for(const change of [{recovery:false},{readOnly:'off'},{hot:'off'},{paused:'pause requested'},{receiver:true},{lsn:'0/300BF21'},
  {target:'W8_B2'},{action:'promote'},{timeline:'latest'},{directory:'/var/lib/postgresql/data'},{sockets:'/tmp/pgsocket'},{listen:'localhost'}]){
  assert.throws(()=>checkReplayPoint({...facts,...change},b));
 }
});

test('intermediate PITR cuts release the FILE fence and permit subsequent writes to the same reward store',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'w8-checkpoint-')),path=join(directory,'rewards.json');
 const store=createAutomaticRewardStore(path);
 t.after(async()=>{await unlink(path);await rmdir(directory);});
 let drains=0;
 const journal={async drain(){drains++;}};
 const publish=label=>store.transaction(state=>{state.w8PitrCheckpoint={label};});
 await publish('B0');
 for(const [previous,next] of [['B0','B'],['B','B2']]){
  await withPitrCheckpointLock({directory},journal,async()=>{
   assert((await stat(path+'.lock')).isFile());
   assert.equal((await store.read()).w8PitrCheckpoint.label,previous);
  });
  await assert.rejects(stat(path+'.lock'),{code:'ENOENT'});
  await publish(next);
 }
 assert.equal(drains,2);
 assert.equal((await store.read()).w8PitrCheckpoint.label,'B2');
});
