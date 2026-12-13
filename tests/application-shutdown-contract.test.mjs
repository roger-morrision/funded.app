import test from 'node:test';
import assert from 'node:assert/strict';
const module=await import('../server/application-shutdown.mjs').catch(()=>({}));

test('production shutdown requires every named service and core store closure',()=>{
  assert.equal(typeof module.requireApplicationShutdown,'function');
  const services=Object.fromEntries(module.APPLICATION_SHUTDOWN_ROLES.map(name=>[name,{stop(){},async drain(){}}]));
  assert.throws(()=>module.requireApplicationShutdown({services:{},store:{close(){}}}));
  assert.throws(()=>module.requireApplicationShutdown({services,store:{}}));
  assert.equal(module.requireApplicationShutdown({services,store:{close(){}}}).length,module.APPLICATION_SHUTDOWN_ROLES.length);
  const missing={...services};delete missing.financialWorkers;assert.throws(()=>module.requireApplicationShutdown({services:missing,store:{close(){}}}));
});
