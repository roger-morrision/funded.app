import test from 'node:test';
import assert from 'node:assert/strict';
import {createAppTradeReferralBackfill} from '../server/app-trade-referral-backfill.mjs';
import {startOutflowAlerts} from '../server/outflow-alerts.mjs';
import {createLaunchPostEmailWorker} from '../server/launch-post-email.mjs';
import {createMigrationPostEmailWatcher} from '../server/migration-post-email.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
const turn=()=>new Promise(r=>setImmediate(r));

test('referral backfill stop prevents manual restart and joins PG reads',async()=>{
  const gate=deferred();let reads=0;
  const worker=createAppTradeReferralBackfill({store:{read(){reads++;return gate.promise;}},cluster:'devnet',enabled:true,logger:{error(){}}});
  const tick=worker.tick();worker.stop();
  assert.equal(typeof worker.drain,'function');let done=false;const drain=worker.drain().then(()=>{done=true;});
  await turn();assert.equal(done,false);await worker.tick();worker.start();assert.equal(reads,1);
  gate.resolve({});await tick;await drain;
});

test('outflow controller joins accepted email and stops all scheduler callbacks',async()=>{
  const gate=deferred(),callbacks=[];let checks=0;
  const schedule=callback=>{callbacks.push(callback);return{unref(){}};};
  const worker=startOutflowAlerts({watcher:{async check(){checks++;await gate.promise;}},scheduleTimeout:schedule,scheduleInterval:schedule,logger:{error(){}}});
  assert.equal(typeof worker.stop,'function');assert.equal(typeof worker.drain,'function');
  const tick=worker.tick();worker.stop();for(const callback of callbacks)await callback();
  let done=false;const drain=worker.drain().then(()=>{done=true;});await turn();assert.equal(done,false);
  gate.resolve();await tick;await drain;await worker.tick();assert.equal(checks,1);
});

for(const [name,factory]of [['launch email',createLaunchPostEmailWorker],['migration email',createMigrationPostEmailWatcher]]){
  test(`${name} controller is permanently stopped and exposes drain`,async()=>{
    let writes=0;const worker=factory({store:{async update(){writes++;}},cluster:'devnet',env:{}});
    worker.stop();assert.equal(typeof worker.drain,'function');worker.start();await worker.tick();await worker.drain();assert.equal(writes,0);
  });
}
