import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// The actual app gets only its selected reader environment. Do not relay
// process logs, exception strings, URL values or credential file contents.
export async function checkApplication(env) {
  assert.equal(env.HOST,'127.0.0.1');
  assert.equal(env.PORT,'18890');
  const child = spawn(process.execPath,['server/index.mjs'],{env,stdio:['ignore','ignore','pipe']});
  let diagnostic = '', served = false;
  child.stderr.on('data',chunk => { diagnostic=(diagnostic+chunk).slice(-4096); });
  const finished = once(child,'exit');
  const get = async path => {
    const response = await fetch('http://127.0.0.1:18890' + path,{redirect:'error',signal:AbortSignal.timeout(5000)});
    if (response.status !== 200) throw Object.assign(Error('Unhealthy route'),{code:(path.endsWith('health')?'HEALTH_':'CONFIG_')+response.status});
    return response.json();
  };
  try {
    let config;
    for(let attempt=0;attempt<120 && child.exitCode === null;attempt++) {
      try { config=await get('/api/v3-launch-config'); break; }
      catch(error) { if(error?.cause?.code !== 'ECONNREFUSED') throw error; }
      await delay(150);
    }
    if(!config) {
      const missing=diagnostic.match(/Cannot find (?:module|package) ['"]([@\w./-]+)['"]/);
      if(missing) throw Object.assign(Error('App source dependency missing'),{code:('MISSING_'+missing[1].split('/').at(-1)).replace(/[^a-zA-Z0-9]/g,'_').toUpperCase()});
      const frames=[...diagnostic.matchAll(/(?:server\/)?([\w-]+\.m?js):(\d+):\d+/g)].slice(0,7);
      if(frames.length) throw Object.assign(Error('App startup failed'),{code:frames.map(([,file,line]) => file.replace(/[^a-zA-Z0-9]/g,'_').toUpperCase()+'_'+line).join('__')});
      const frame=diagnostic.match(/(?:server\/)?([\w-]+\.m?js):(\d+)/);
      const code = frame ? ('APP_'+frame[1].replace(/[^a-zA-Z0-9]/g,'_')+'_'+frame[2]).toUpperCase() : (diagnostic.match(/\bERR_[A-Z0-9_]+\b/)?.[0] ?? (child.exitCode===null?'APP_TIMEOUT':'APP_STARTUP'));
      throw Object.assign(Error('App did not listen'),{code});
    }
    assert.equal(config.cluster,'devnet');
    assert.equal(config.ready,false);
    assert.equal(config.atomicLaunchV1.enabled,false);
    assert.equal((await get('/api/health')).ok,true);
    const recovery = await fetch('http://127.0.0.1:18890/api/custody/reward-vault/recover',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{origin:'https://funded.vip','content-type':'application/json'},
      body:JSON.stringify({mint:config.programId,preparationId:'0'.repeat(64)})
    });
    assert.equal(recovery.status,401);
    assert.match((await recovery.json()).error,/Sign in with the launch creator wallet/);
    const canary=env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED==='false';
    for(const action of ['collect','settle-v3','community-funding','holder-reward-funding',...(canary?['operations-payout']:[])]) {
      const funding=action.endsWith('-funding')||action==='operations-payout';
      const url = 'http://127.0.0.1:18890/api/keeper/' + (funding?'disburse-v3':action);
      const payload = {mint:config.programId,...(action!=='collect'?{collectionSignature:'1'.repeat(64)}:{}),...(funding?{action}:{})};
      const request = async headers => {
        const response = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
          headers:{'content-type':'application/json',...headers},body:JSON.stringify(payload)});
        if(response.status===503&&canary&&action!=='collect'){
          assert.equal((await response.json()).error,funding?'Automatic funding for this category is not activated.':'Automatic V3 settlement is not activated.');
        }else await response.body?.cancel();
        return response.status;
      };
      assert.equal(await request({}),401);
      assert.equal(await request({authorization:'Bearer '+env.FUNDED_API_TOKEN}),canary&&action!=='collect'?503:409);
    }
    served = true;
    return config.generationAdmission;
  } finally {
    if(child.exitCode===null) child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),10000);
    try {
      const [code] = await finished;
      if(served && code!==0) throw Error('App shutdown failed');
      if(code!==0 && child.signalCode) throw Error('App shutdown unconfirmed');
    } finally { clearTimeout(timer); }
  }
}
