import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import bs58 from 'bs58';
import {createHeliusBonusPriceReader,BONUS_USD_FEEDS} from '../../server/daily-bonus-helius-price.mjs';

const rpcUrl='https://mainnet.helius-rpc.com/?api-key=unit-test';
const beforeTime=1796126400,signature=bs58.encode(Buffer.alloc(64,7));
function transaction(){
  const data=Buffer.alloc(101);
  createHash('sha256').update('global:update_price_feed').digest().subarray(0,8).copy(data);
  data.writeUInt32LE(85,8);Buffer.from(BONUS_USD_FEEDS.SOL.id,'hex').copy(data,13);
  data.writeBigInt64BE(2000000000n,45);data.writeBigUInt64BE(1000n,53);data.writeInt32BE(-8,61);
  data.writeBigInt64BE(BigInt(beforeTime-2),65);data.writeBigInt64BE(BigInt(beforeTime-3),73);
  return {slot:100,blockTime:beforeTime-1,meta:{err:null},transaction:{signatures:[signature],message:{
    accountKeys:['pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT','rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ',BONUS_USD_FEEDS.SOL.account],
    instructions:[{programIdIndex:0,accounts:[0,1,0,0,0,2],data:bs58.encode(data)}]}}};
}
const response=(method,{finality='finalized'}={})=>Response.json({jsonrpc:'2.0',id:1,result:
  method==='getGenesisHash'?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':
    method==='getTransactionsForAddress'?{data:[transaction()]}:
      method==='getTransaction'?transaction():{value:[{slot:100,confirmationStatus:finality}]}});
const rateLimited=()=>new Response('rate limited',{status:429});

test('historical price reader retries a bounded 429 and still verifies exact finalized Pyth evidence',async()=>{
  let calls=0;
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;return calls===1?rateLimited():response(JSON.parse(options.body).method);
  }});
  const proof=await read({asset:'SOL',beforeTime});
  assert.equal(proof.signature,signature);assert.equal(proof.feedId,BONUS_USD_FEEDS.SOL.id);
  assert.equal(proof.price,'2000000000');assert.equal(calls,5);
});

test('historical price reader stops after four rate-limited attempts',async()=>{
  let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,
    fetchImpl:async()=>{calls++;return rateLimited();}});
  await assert.rejects(read({asset:'SOL',beforeTime}),/HTTP 429/);assert.equal(calls,4);
});

test('historical price reader serializes and paces the finalized transaction and status requests',async()=>{
  let active=0,maxActive=0;const starts=[];
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:5,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    active++;maxActive=Math.max(maxActive,active);starts.push(performance.now());
    await new Promise(resolve=>setTimeout(resolve,3));active--;
    return response(JSON.parse(options.body).method);
  }});
  await read({asset:'SOL',beforeTime});
  assert.equal(maxActive,1);assert.equal(starts.length,4);
  for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=4);
});

test('a queued historical price cancellation rejects before dispatch and cannot poison the next read',async()=>{
  const controller=new AbortController();let calls=0,finish,entered;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;if(calls===1){entered();return new Promise(resolve=>{finish=resolve;});}
    return response(JSON.parse(options.body).method);
  }});
  const first=read({asset:'SOL',beforeTime});await firstEntered;
  const queued=read({asset:'SOL',beforeTime,signal:controller.signal});
  controller.abort(new Error('Cancelled queued price'));
  await assert.rejects(queued,/Cancelled queued price/);assert.equal(calls,1);
  finish(response('getGenesisHash'));assert.equal((await first).signature,signature);
});

test('historical price cancellation interrupts rate-limit backoff without another request',async()=>{
  const controller=new AbortController();let calls=0,entered;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:100,fetchImpl:async()=>{
    calls++;entered();return rateLimited();
  }});
  const pending=read({asset:'SOL',beforeTime,signal:controller.signal});await firstEntered;
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort(new Error('Cancelled price backoff'));
  await assert.rejects(pending,/Cancelled price backoff/);
  await new Promise(resolve=>setTimeout(resolve,10));assert.equal(calls,1);
});

test('429 recovery cannot accept a Pyth update whose signature is not finalized',async()=>{
  let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;return calls===1?rateLimited():response(JSON.parse(options.body).method,{finality:'confirmed'});
  }});
  await assert.rejects(read({asset:'SOL',beforeTime}),/finality or identity changed/);
});

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const withRetryAfter=value=>new Response('private-provider-body',{status:429,headers:{'retry-after':value}});

test('a 60 second Retry-After fails closed inside the original deadline without retrying early',async()=>{
  let calls=0;
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:60,
    fetchImpl:async()=>{calls++;return withRetryAfter('60');}});
  await assert.rejects(read({asset:'SOL',beforeTime}),error=>{
    assert.equal(error.code,'BONUS_PRICE_RPC_FAILED');
    assert.equal(error.diagnostics.method,'getGenesisHash');
    assert.equal(error.diagnostics.httpStatus,429);
    assert.equal(error.diagnostics.attempts,1);
    assert.ok(error.diagnostics.cooldownRemainingMs>59_000);
    return true;
  });
  assert.equal(calls,1);
});

test('seconds Retry-After prevents an early retry while finalized evidence still succeeds',async()=>{
  const starts=[];
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:3000,
    fetchImpl:async(_url,options)=>{starts.push(performance.now());
      return starts.length===1?withRetryAfter('1'):response(JSON.parse(options.body).method);}});
  assert.equal((await read({asset:'SOL',beforeTime})).signature,signature);
  assert.equal(starts.length,5);
  assert.ok(starts[1]-starts[0]>=1000,`retried after ${starts[1]-starts[0]}ms`);
});

test('HTTP-date Retry-After prevents dispatch before the advertised time',async()=>{
  let target;const starts=[];
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:3000,
    fetchImpl:async(_url,options)=>{starts.push(Date.now());
      if(starts.length===1){target=Math.ceil((Date.now()+1000)/1000)*1000;return withRetryAfter(new Date(target).toUTCString());}
      return response(JSON.parse(options.body).method);}});
  assert.equal((await read({asset:'SOL',beforeTime})).signature,signature);
  assert.ok(starts[1]>=target,`retried ${target-starts[1]}ms too early`);
});

test('an exhausted 429 leaves a reader-wide cooldown for the next queued call',async()=>{
  let calls=0;
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,max429Retries:0,rpcTimeoutMs:60,
    fetchImpl:async()=>{calls++;return withRetryAfter('60');}});
  await assert.rejects(read({asset:'SOL',beforeTime}),/HTTP 429/);
  await assert.rejects(read({asset:'SOL',beforeTime}),error=>{
    assert.equal(error.diagnostics.attempts,0);
    assert.ok(error.diagnostics.cooldownRemainingMs>59_000);return true;
  });
  assert.equal(calls,1);
});

test('a queued RPC cannot acquire a fresh deadline after a preceding 429',async()=>{
  let calls=0,entered,finish;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,max429Retries:0,rpcTimeoutMs:80,
    fetchImpl:async()=>{calls++;entered();return new Promise(resolve=>{finish=resolve;});}});
  const first=read({asset:'SOL',beforeTime});await firstEntered;
  const queued=read({asset:'SOL',beforeTime});
  await pause(30);finish(withRetryAfter('1'));
  await assert.rejects(first,/HTTP 429/);
  await assert.rejects(queued,error=>{
    assert.equal(error.code,'BONUS_PRICE_RPC_FAILED');assert.equal(error.diagnostics.attempts,0);
    assert.ok(error.diagnostics.elapsedMs>=25);return true;
  });
  assert.equal(calls,1);
});

test('malformed and past Retry-After retain the bounded exponential fallback',async()=>{
  for(const header of ['-1','0.5','1e2','invalid','2099-01-01T00:00:00Z','Tue, 31 Feb 2099 00:00:00 GMT','Thu, 01 Jan 1970 00:00:00 GMT','0']){
    let calls=0;
    const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:8,rpcTimeoutMs:200,max429Retries:1,
      fetchImpl:async(_url,options)=>{calls++;return calls===1?withRetryAfter(header):response(JSON.parse(options.body).method);}});
    assert.equal((await read({asset:'SOL',beforeTime})).signature,signature,header);assert.equal(calls,5,header);
  }
});

test('valid obsolete HTTP-date cooldowns use the RFC fifty-year interpretation',async()=>{
  // 2075 is within fifty years of the test's 2026 clock; Date.parse alone
  // interprets a two-digit 75 as 1975 and would silently ignore this cooldown.
  const date=new Date('2075-01-01T00:00:00Z'),modern=date.toUTCString();
  const weekdays={Mon:'Monday',Tue:'Tuesday',Wed:'Wednesday',Thu:'Thursday',Fri:'Friday',Sat:'Saturday',Sun:'Sunday'};
  const obsolete=modern.replace(/^(\w+), (\d+) (\w+) \d{2}(\d{2})/,(_all,day,dayOfMonth,month,year)=>
    `${weekdays[day]}, ${dayOfMonth}-${month}-${year}`);
  for(const header of [obsolete,'9'.repeat(400)]){
    let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:200,
      fetchImpl:async()=>{calls++;return withRetryAfter(header);}});
    await assert.rejects(read({asset:'SOL',beforeTime}),error=>{
      assert.equal(error.diagnostics.attempts,1);assert.equal(error.diagnostics.cooldownRemainingMs,2_147_483_647);return true;
    });
    await assert.rejects(read({asset:'SOL',beforeTime}));assert.equal(calls,1);
  }
});

test('asctime HTTP-date is interpreted as UTC in a non-UTC process',()=>{
  const moduleUrl=new URL('../../server/daily-bonus-helius-price.mjs',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','--eval',`
    import assert from 'node:assert/strict';
    import {createHeliusBonusPriceReader} from ${JSON.stringify(moduleUrl)};
    let calls=0;
    const modern=new Date('2075-01-01T00:00:00Z').toUTCString();
    const header=modern.replace(/^(\\w+), (\\d+) (\\w+) (\\d+) (\\S+) GMT$/,(_all,day,date,month,year,time)=>
      day+' '+month+' '+(Number(date)<10?' '+Number(date):date)+' '+time+' '+year);
    for(const value of [header,header.replace('  1 ',' 01 ')]){
      calls=0;
      const read=createHeliusBonusPriceReader({rpcUrl:${JSON.stringify(rpcUrl)},minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:200,
        fetchImpl:async()=>{calls++;return new Response('private-body',{status:429,headers:{'retry-after':value}});}});
      await assert.rejects(read({asset:'SOL',beforeTime:${beforeTime}}));
      assert.equal(calls,1,value);
    }
  `],{env:{TZ:'Asia/Bangkok'},encoding:'utf8',timeout:5000,windowsHide:true});
  assert.equal(child.status,0,child.stderr);
});

test('leap-second HTTP-date is rounded forward instead of retrying early',async()=>{
  const header=new Date('2075-12-31T23:59:59Z').toUTCString().replace(':59 GMT',':60 GMT');
  let calls=0;
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:200,
    fetchImpl:async()=>{calls++;return withRetryAfter(header);}});
  await assert.rejects(read({asset:'SOL',beforeTime}));assert.equal(calls,1);
});

test('cancellation during provider cooldown cannot schedule a later retry',async()=>{
  const controller=new AbortController();let calls=0,entered;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:2000,
    fetchImpl:async()=>{calls++;entered();return withRetryAfter('1');}});
  const pending=read({asset:'SOL',beforeTime,signal:controller.signal});await firstEntered;
  await pause(10);controller.abort(new Error('Cancelled provider cooldown'));
  await assert.rejects(pending,/Cancelled provider cooldown/);
  await pause(1050);assert.equal(calls,1);
});

test('a late 429 from an aborted fetch cannot release another attempt',async()=>{
  const controller=new AbortController();let calls=0,entered,finish;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,
    fetchImpl:async()=>{calls++;entered();return new Promise(resolve=>{finish=resolve;});}});
  const pending=read({asset:'SOL',beforeTime,signal:controller.signal});await firstEntered;
  controller.abort(new Error('Cancelled delayed provider'));
  await assert.rejects(pending,/Cancelled delayed provider/);
  finish(withRetryAfter('0'));await pause(15);assert.equal(calls,1);
});

test('expired queued and in-flight RPC deadlines cannot dispatch after a late response',async()=>{
  let calls=0,entered,finish;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,rpcTimeoutMs:30,
    fetchImpl:async()=>{calls++;entered();return new Promise(resolve=>{finish=resolve;});}});
  const first=read({asset:'SOL',beforeTime});await firstEntered;
  const queued=read({asset:'SOL',beforeTime});
  const results=await Promise.allSettled([first,queued,pause(50)]);
  for(const result of results.slice(0,2)){
    assert.equal(result.status,'rejected');assert.equal(result.reason.code,'BONUS_PRICE_RPC_FAILED');
  }
  finish(withRetryAfter('0'));await pause(15);assert.equal(calls,1);
});

for(const stage of ['fetch','json','rate-limit body']){
  test('cancellation keeps the price queue occupied until physical '+stage+' completion',async()=>{
    const controller=new AbortController();
    let entered,release,calls=0;
    const started=new Promise(resolve=>{entered=resolve;});
    const blocked=new Promise(resolve=>{release=resolve;});
    const hold=()=>{entered();return blocked;};
    const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:0,retryBaseMs:1,fetchImpl:async(_url,options)=>{
      const method=JSON.parse(options.body).method;
      if(++calls>1)return response(method);
      if(stage==='fetch')return hold();
      if(stage==='json')return {ok:true,status:200,json:hold};
      return {ok:false,status:429,arrayBuffer:hold};
    }});
    const first=read({asset:'SOL',beforeTime,signal:controller.signal});
    await started;
    const queued=read({asset:'SOL',beforeTime});
    controller.abort(new Error('Cancelled while provider still running'));
    await assert.rejects(first,/Cancelled while provider still running/);
    await new Promise(resolve=>setImmediate(resolve));
    const beforeRelease=calls;
    release(response('getGenesisHash'));
    assert.equal((await queued).signature,signature);
    assert.equal(beforeRelease,1);
    assert.equal(calls,5);
  });
}

test('synchronously late transport and JSON parsing cannot outlive the original RPC deadline',async()=>{
  for(const stage of ['transport','json']){
    let calls=0;
    const delay=()=>{const end=performance.now()+40;while(performance.now()<end){/* Offline event-loop stall. */}};
    const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:0,retryBaseMs:1,rpcTimeoutMs:15,
      fetchImpl:async(_url,options)=>{
        calls++;if(stage==='transport')delay();
        const result=response(JSON.parse(options.body).method);
        if(stage==='json'){
          const json=result.json.bind(result);result.json=async()=>{delay();return json();};
        }
        return result;
      }});
    await assert.rejects(read({asset:'SOL',beforeTime}),error=>{
      assert.equal(error.code,'BONUS_PRICE_RPC_FAILED');assert.equal(error.diagnostics.method,'getGenesisHash');
      assert.equal(error.diagnostics.attempts,1);return true;
    });
    assert.equal(calls,1,stage);
  }
});

test('provider failures retain only typed allowlisted diagnostics and never retry JSON-RPC errors',async()=>{
  const secret='private-key-and-provider-text';
  const cases=[
    {fetch:()=>new Response(secret,{status:503}),httpStatus:503},
    {fetch:()=>Response.json({error:{code:-32005,message:secret,data:{url:rpcUrl,params:[secret]}}}),httpStatus:200,rpcCode:-32005},
    {fetch:()=>Response.json({error:{code:secret,message:secret}}),httpStatus:200},
    {fetch:()=>{throw new Error(`${rpcUrl} ${secret}`);}},
    {fetch:()=>new Response(`invalid JSON ${secret}`),httpStatus:200},
  ];
  for(const fixture of cases){
    let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,
      fetchImpl:async()=>{calls++;return fixture.fetch();}});
    await assert.rejects(read({asset:'SOL',beforeTime}),error=>{
      assert.equal(error.name,'HistoricalPriceRpcError');assert.equal(error.code,'BONUS_PRICE_RPC_FAILED');
      assert.deepEqual(Object.keys(error.diagnostics).sort(),['attempts','cooldownRemainingMs','elapsedMs','method',
        ...(fixture.httpStatus?['httpStatus']:[]),...(fixture.rpcCode?['rpcCode']:[])].sort());
      assert.equal(error.diagnostics.httpStatus,fixture.httpStatus);assert.equal(error.diagnostics.rpcCode,fixture.rpcCode);
      assert.equal(error.diagnostics.attempts,1);assert.equal(error.diagnostics.method,'getGenesisHash');
      assert.equal(error.cause,undefined);assert.ok(Number.isSafeInteger(error.diagnostics.elapsedMs));
      assert.doesNotMatch(JSON.stringify(error)+String(error),/private-key|unit-test|https:|invalid JSON/);
      return true;
    });
    assert.equal(calls,1);
  }
});
