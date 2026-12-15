import test from 'node:test';
import assert from 'node:assert/strict';
import {createTokenCache} from '../server/token-cache.mjs';
import {createProductMetricsStore} from '../server/product-metrics.mjs';
import deletedMints from '../config/deleted-devnet-mints.json' with {type:'json'};
const gate=()=>Promise.withResolvers();

test('token cache excludes deleted Devnet mints before writes, reads and pagination',async()=>{
  const deleted=deletedMints[0], mint='11111111111111111111111111111111', other='So11111111111111111111111111111111111111112';
  const rows=[{mint:deleted,volume24hUsd:100},{mint,volume24hUsd:2},{mint:other,volume24hUsd:1}];
  for(const cluster of ['devnet','mainnet-beta']){
    const memory=createTokenCache({cluster,databaseUrl:null});
    const deletedCount=await memory.upsert(Array.from({length:200},()=>rows[0]));
    assert.equal(deletedCount,cluster==='devnet'?0:200);
    assert.equal(await memory.upsert([...Array(200).fill(rows[0]),rows[1]]),cluster==='devnet'?1:200);
    await memory.upsert(rows.slice(1));
    assert.deepEqual([...await memory.read([deleted,mint])].map(([key])=>key),cluster==='devnet'?[mint]:[deleted,mint]);
    assert.deepEqual((await memory.list({limit:1,offset:1})).map(row=>row.mint),[cluster==='devnet'?other:mint]);

    const queries=[];
    const cache=createTokenCache({cluster,injectedPool:{async query(sql,params){
      queries.push({sql,params});
      if(sql.startsWith('CREATE')||sql.startsWith('INSERT'))return{rows:[]};
      let selected=rows;
      if(sql.includes('mint = ANY($2)'))selected=selected.filter(row=>params[1].includes(row.mint));
      else{
        selected=selected.filter(row=>!(params[3]||[]).includes(row.mint));
        selected=selected.slice(params[2],params[2]+params[1]);
      }
      return{rows:selected.map(data=>({mint:data.mint,data,updated_at:new Date(0)}))};
    }}});
    assert.equal(await cache.upsert([rows[0]]),cluster==='devnet'?0:1);
    assert.equal(queries.some(row=>row.sql.startsWith('INSERT')),cluster!=='devnet');
    assert.deepEqual([...await cache.read([...Array(200).fill(deleted),mint])].map(([key])=>key),cluster==='devnet'?[mint]:[deleted,mint]);
    assert.deepEqual((await cache.list({limit:1,offset:1})).map(row=>row.mint),[cluster==='devnet'?other:mint]);
    const paged=queries.find(row=>row.sql.includes('LIMIT'));
    assert.match(paged.sql,/mint\s*<>\s*ALL\(\$4(?:::text\[\])?\)/);
    await cache.close();await memory.close();
  }
});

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
