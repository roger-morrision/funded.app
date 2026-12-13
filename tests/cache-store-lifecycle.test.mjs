import test from 'node:test';
import assert from 'node:assert/strict';
import {createTokenCache} from '../server/token-cache.mjs';
import {createProductMetricsStore} from '../server/product-metrics.mjs';
const gate=()=>Promise.withResolvers();

test('token cache retains cold initialization and subsequent INSERT before pool closure',async()=>{
  const init=gate();let inserted=false,closed=false;
  const cache=createTokenCache({cluster:'devnet',injectedPool:{async query(sql){if(sql.startsWith('CREATE'))await init.promise;else inserted=true;return{rows:[]};},async end(){assert.equal(inserted,true);closed=true;}}});
  const pending=cache.upsert([{mint:'11111111111111111111111111111111'}]);
  assert.equal(typeof cache.drain,'function');cache.stop();let done=false;const drain=cache.drain().then(()=>{done=true;});
  await new Promise(setImmediate);assert.equal(done,false);init.resolve();await pending;await drain;await cache.close();assert.equal(closed,true);
});

test('product metrics stop cancels maintenance and drains its accepted report before close',async()=>{
  const prune=gate();let ended=false;
  const metrics=createProductMetricsStore(null,{async query(sql){if(sql.startsWith('DELETE'))await prune.promise;return{rows:[]};},async end(){ended=true;}});
  assert.equal(typeof metrics.stop,'function');assert.equal(typeof metrics.drain,'function');
  const pending=metrics.report('devnet');metrics.stop();let done=false;const drain=metrics.drain().then(()=>{done=true;});
  await new Promise(setImmediate);assert.equal(done,false);prune.resolve();await pending;await drain;await metrics.close();assert.equal(ended,true);
});
