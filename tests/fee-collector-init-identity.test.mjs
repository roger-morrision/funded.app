import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../scripts/fee-collector-health.mjs';

const entryPath='/app/scripts/run-fee-collector.mjs';
const stat=(pid,parent,state='S',start=100)=>`${pid} (MainThread) ${[state,parent,...Array(17).fill(0),start,...Array(5).fill(0)].join(' ')}\n`;
function fixture({init=true,children='7',processes={7:{}}}={}){
 const text=new Map(),links=new Map();
 if(init){text.set('/proc/1/comm','docker-init\n');links.set('/proc/1/exe','/sbin/docker-init');text.set('/proc/1/task/1/children',children);}
 for(const [key,value] of Object.entries(processes)){
  const pid=Number(key),parent=value.parent??(pid===1?0:1);
  text.set(`/proc/${pid}/stat`,value.stat??stat(pid,parent,value.state??'S'));
  text.set(`/proc/${pid}/cmdline`,value.command??`node\0scripts/run-fee-collector.mjs\0`);
  links.set(`/proc/${pid}/exe`,value.exe??'/usr/local/bin/node');links.set(`/proc/${pid}/cwd`,value.cwd??'/app');
 }
 const read=map=>async path=>{if(!map.has(path))throw Object.assign(Error('Process vanished'),{code:'ENOENT'});return map.get(path);};
 return{text,links,detect:()=>{assert.equal(typeof api.detectFeeCollectorPid,'function');return api.detectFeeCollectorPid({entryPath,readText:read(text),readLink:read(links)});}};
}

test('Docker init identifies only its exact direct Node collector child',async()=>{
 const f=fixture({children:'7 12',processes:{7:{},12:{command:'node\0scripts/other-worker.mjs\0'}}});
 assert.equal(await f.detect(),7);
});

test('direct PID one Node collector is recognized with an absolute entry path',async()=>{
 const f=fixture({init:false,processes:{1:{command:`/usr/local/bin/node\0${entryPath}\0`}}});assert.equal(await f.detect(),1);
});

test('wrong dead health-probe ambiguous or malformed process trees fail closed',async()=>{
 const cases=[{processes:{7:{command:'node\0scripts/other-worker.mjs\0'}}},
  {processes:{7:{state:'Z'}}},{processes:{7:{command:'node\0scripts/run-fee-collector.mjs\0--check\0'}}},
  {children:'7 8',processes:{7:{},8:{}}},{children:'7 nope'},{children:'7 7'},
  {children:'0'},{children:'-7'},{children:'9007199254740992'},{processes:{7:{parent:2}}},
  {processes:{7:{exe:'/usr/bin/python'}}},{processes:{7:{cwd:'/wrong'}}},
  {processes:{7:{stat:'not a process'}}},{processes:{7:{command:'node\0scripts/run-fee-collector.mjs'}}},
  {init:false,processes:{1:{command:'node\0scripts/run-fee-collector.mjs\0--check\0'}}}];
 for(const row of cases)assert.equal(await fixture(row).detect(),0,JSON.stringify(row));
 const absent=fixture();absent.text.delete('/proc/7/stat');assert.equal(await absent.detect(),0);
 const fakeInit=fixture();fakeInit.links.set('/proc/1/exe','/usr/bin/python');assert.equal(await fakeInit.detect(),0);
});

test('a collector replaced during identity reads cannot inherit the prior process identity',async()=>{
 const f=fixture();let reads=0;
 assert.equal(typeof api.detectFeeCollectorPid,'function');
 assert.equal(await api.detectFeeCollectorPid({entryPath,readText:async path=>{
  if(path==='/proc/7/stat'&&++reads===2)return stat(7,1,'S',101);return f.text.get(path);},readLink:async path=>f.links.get(path)}),0);
});

test('health assessment binds the heartbeat to the detected init worker PID',async()=>{
 const expectedPid=await fixture().detect(),now=1_000_000,build='a'.repeat(40),at=new Date(now).toISOString();
 const row={version:1,role:'fee-collector',build,pid:7,cluster:'devnet',status:'in-progress',at,tickStartedAt:at,
  completedStageCount:49,stage:'candidate',checked:48,collected:0,settled:0,disbursed:0,settlementErrors:0,pendingSettlement:0,lastCompletedTick:null};
 const options={build,cluster:'devnet',expectedPid,now,isAlive:pid=>pid===7};
 assert.equal(api.assessFeeCollectorHealth(row,options),true);
 assert.equal(api.assessFeeCollectorHealth({...row,pid:1},options),false);
 assert.equal(api.assessFeeCollectorHealth(row,{...options,expectedPid:0}),false);
});
