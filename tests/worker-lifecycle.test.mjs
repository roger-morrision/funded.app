import test from 'node:test';
import assert from 'node:assert/strict';
const processModule=await import('../server/process-lifecycle.mjs').catch(()=>({}));
const workerModule=await import('../server/worker-lifecycle.mjs').catch(()=>({}));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('worker stop permanently refuses timer and manual roots and joins descendants',async()=>{
  assert.equal(typeof workerModule.createWorkerLifecycle,'function');
  const lifecycle=processModule.createProcessLifecycle(),timers=new Set(),cancelled=[];
  const schedule=fn=>{timers.add(fn);return fn;};
  const worker=workerModule.createWorkerLifecycle({name:'test',lifecycle,scheduleTimeout:schedule,scheduleInterval:schedule,cancelTimeout:h=>cancelled.push(h),cancelInterval:h=>cancelled.push(h)});
  const gate=deferred();let count=0;
  await worker.run(scope=>{void scope.runChild('pg-finalizer',()=>gate.promise);count++;});
  worker.timeout(()=>{count++;},10);worker.interval(()=>{count++;},10);
  worker.stop();worker.stop();assert.equal(worker.stopped,true);assert.equal(cancelled.length,2);
  for(const callback of timers)callback();
  assert.equal(await worker.run(()=>count++),false);assert.equal(worker.timeout(()=>count++,1),undefined);
  let drained=false;const drain=worker.drain().then(()=>{drained=true;});await turn();assert.equal(drained,false);
  gate.resolve();await drain;assert.equal(count,1);
});

test('worker drain retains unexpected failure after work has settled',async()=>{
  assert.equal(typeof workerModule.createWorkerLifecycle,'function');
  const worker=workerModule.createWorkerLifecycle({name:'test',lifecycle:processModule.createProcessLifecycle()});
  await assert.rejects(worker.run(()=>{throw Error('private');}));worker.stop();
  await assert.rejects(worker.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});

test('sealed process refusal before acceptance is not a failed worker tick',async()=>{
  const lifecycle=processModule.createProcessLifecycle(),worker=workerModule.createWorkerLifecycle({name:'test',lifecycle});
  lifecycle.sealRoots(['worker']);
  await assert.rejects(worker.run(()=>assert.fail('refused worker invoked')),{code:'PROCESS_ADMISSION_CLOSED'});
  worker.stop();await worker.drain();
});
