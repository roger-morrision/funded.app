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
test('optional identity client is strictly named and joined without weakening existing shutdown roles',async()=>{
 const services=Object.fromEntries(module.APPLICATION_SHUTDOWN_ROLES.map(name=>[name,{stop(){},async drain(){}}])),events=[],identity={stop(){events.push('stop');},async drain(){events.push('drain');}},controllers=module.requireApplicationShutdown({services:{...services,walletReferralClient:identity},store:{close(){}}});assert.equal(controllers.length,module.APPLICATION_SHUTDOWN_ROLES.length+1);assert(controllers.includes(identity));for(const c of controllers)c.stop();await Promise.all(controllers.map(c=>c.drain()));assert.deepEqual(events,['stop','drain']);
 assert.throws(()=>module.requireApplicationShutdown({services:{...services,walletReferralClient:{stop(){}}},store:{close(){}}}));assert.throws(()=>module.requireApplicationShutdown({services:{...services,unknownClient:identity},store:{close(){}}}));const missing={...services,walletReferralClient:identity};delete missing.market;assert.throws(()=>module.requireApplicationShutdown({services:missing,store:{close(){}}}));
});
