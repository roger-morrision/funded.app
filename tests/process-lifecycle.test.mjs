import test from 'node:test';
import assert from 'node:assert/strict';

const module = await import('../server/process-lifecycle.mjs').catch(()=>({}));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('process lifecycle synchronously registers roots and seals new admission',async()=>{
  assert.equal(typeof module.createProcessLifecycle,'function');
  const lifecycle=module.createProcessLifecycle(),gate=deferred();let invoked=false;
  const pending=lifecycle.runRoot({group:'http',name:'request'},()=>gate.promise);
  assert.equal(lifecycle.stats().active,1);
  lifecycle.sealRoots(['http']);
  await assert.rejects(lifecycle.runRoot({group:'http',name:'late'},()=>{invoked=true;}),{code:'PROCESS_ADMISSION_CLOSED'});
  assert.equal(invoked,false);gate.resolve(42);assert.equal(await pending,42);await lifecycle.drain(['http']);
});

test('process drain joins detached children and children created during drain',async()=>{
  assert.equal(typeof module.createProcessLifecycle,'function');
  const lifecycle=module.createProcessLifecycle(),first=deferred(),second=deferred();let scope;
  await lifecycle.runRoot({group:'claim',name:'job'},s=>{
    scope=s;void s.runChild('raw-send',async child=>{await first.promise;await child.runChild('journal',()=>second.promise);});return '202';
  });
  lifecycle.sealRoots(['claim']);let drained=false;
  const draining=lifecycle.drain(['claim']).then(()=>{drained=true;});await turn();assert.equal(drained,false);
  first.resolve();await turn();assert.equal(drained,false);
  await assert.rejects(scope.runChild('late',()=>{}),{code:'PROCESS_SCOPE_CLOSED'});
  second.resolve();await draining;assert.equal(lifecycle.stats().active,0);
});

test('process operation uses scoped ownership and refuses closed asynchronous context',async()=>{
  assert.equal(typeof module.createProcessLifecycle,'function');
  const lifecycle=module.createProcessLifecycle(),gate=deferred(),later=deferred();let late;
  await lifecycle.runRoot({group:'http',name:'request'},()=>{
    void lifecycle.runOperation('send',()=>gate.promise);
    late=later.promise.then(()=>lifecycle.runOperation('late',()=>assert.fail('closed scope invoked')));
  });
  lifecycle.sealRoots(['http','operation']);let done=false;
  const drain=lifecycle.drain(['http']).then(()=>{done=true;});await turn();assert.equal(done,false);
  later.resolve();await assert.rejects(late,{code:'PROCESS_SCOPE_CLOSED'});gate.resolve();await drain;
});

test('ordinary operation rejection is joined while fatal failures remain latched safely',async()=>{
  assert.equal(typeof module.createProcessLifecycle,'function');
  const lifecycle=module.createProcessLifecycle();
  await assert.rejects(lifecycle.runOperation('expected',()=>{throw Error('private sentinel');}));
  await lifecycle.drain(['operation']);
  await assert.rejects(lifecycle.runRoot({group:'worker',name:'tick',fatal:true},()=>{throw Error('private sentinel');}));
  await assert.rejects(lifecycle.drain(['worker']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  assert.equal(JSON.stringify(lifecycle.stats()).includes('sentinel'),false);
});

test('handled child operation errors do not poison a fulfilled worker root',async()=>{
  const lifecycle=module.createProcessLifecycle();
  await lifecycle.runRoot({group:'worker',name:'tick',fatal:true},async()=>{
    await lifecycle.runOperation('rpc',()=>Promise.reject(Error('expected provider refusal'))).catch(()=>{});
  });
  await lifecycle.drain(['worker']);
});

test('synchronous work closes its scope before detached microtasks run',async()=>{
  const lifecycle=module.createProcessLifecycle();let late;
  await lifecycle.runRoot({group:'http',name:'request'},()=>{
    late=Promise.resolve().then(()=>lifecycle.runOperation('late',()=>assert.fail('late work invoked')));
  });
  await assert.rejects(late,{code:'PROCESS_SCOPE_CLOSED'});
});
