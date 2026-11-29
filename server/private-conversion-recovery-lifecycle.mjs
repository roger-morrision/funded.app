import assert from 'node:assert/strict';
import {selectPreparedTokenConversionRecovery} from './token-conversion-bootstrap.mjs';

// Capability-free timer utility: it cannot discover/configure a runtime, read a
// journal, authenticate, sign or send. Production registration below supplies
// only the bootstrap's branded, freshly verified read-only page capability.
export function createBoundedRecoveryPageLoop({page,intervalMs=60000,schedule=setTimeout,cancel=clearTimeout,
  drain=async()=>{},close=async()=>{},onError=()=>{}}={}){
  assert(typeof page==='function'&&typeof schedule==='function'&&typeof cancel==='function');
  assert(typeof drain==='function'&&typeof close==='function'&&typeof onError==='function');
  assert(Number.isSafeInteger(intervalMs)&&intervalMs>=1000&&intervalMs<=3600000,'Bounded recovery interval required.');
  let phase='idle',timer=null,pending=null,stopping=null,fault=null,lastResult=null;
  function failed(error){
    fault??=error;
    if(timer!==null){cancel(timer);timer=null;}
    if(phase!=='stopping'&&phase!=='stopped')phase='faulted';
    try{onError();}catch{} // Never expose private exception details in logging.
  }
  function tick(){
    if(phase!=='running')return Promise.reject(fault??Error('Recovery lifecycle is not running.'));
    if(pending)return pending;
    pending=Promise.resolve().then(page).then(result=>{
      assert(result&&Array.isArray(result.attempts)&&result.attempts.length<=32,'Invalid bounded recovery page.');
      lastResult={attempts:result.attempts.length,remaining:result.remaining};return result;
    }).catch(error=>{failed(error);throw error;}).finally(()=>{pending=null;});
    return pending;
  }
  function scheduleNext(){
    if(phase!=='running'||timer!==null)return;
    timer=schedule(()=>{timer=null;void tick().catch(()=>{}).finally(scheduleNext);},intervalMs);
  }
  function start(){
    assert(phase==='idle','Recovery lifecycle cannot be restarted.');phase='running';
    return tick().finally(scheduleNext);
  }
  function stop(){
    if(stopping)return stopping;
    phase='stopping';if(timer!==null){cancel(timer);timer=null;}
    stopping=(async()=>{
      await pending?.catch(()=>{});
      // No timer/manual admission remains before sealing ledger state or
      // closing a private runtime. Cleanup is still required after a failed
      // drain; preserve every failure instead of replacing the original.
      const failures=[];
      try{await drain();}catch(error){failures.push(error);}
      try{await close();}catch(error){failures.push(error);}
      if(failures.length===1)throw failures[0];
      if(failures.length>1)throw new AggregateError(failures,'Recovery shutdown completion unconfirmed.');
      phase='stopped';
    })().catch(error=>{failed(error);phase='stopped';throw error;});
    return stopping;
  }
  return Object.freeze({start,tick,stop,status:()=>({phase,running:phase==='running',faulted:!!fault,lastResult})});
}

export function createPrivateConversionRecoveryLifecycle({runtime,...options}={}){
  assert(runtime?.admission?.role==='controller'&&runtime.admission.mode==='recovery-only',
    'Explicit prepared controller recovery-only runtime required.');
  const selected=selectPreparedTokenConversionRecovery(runtime);
  // Deliberately never call runtime.recoveryWorker.start/recoverNext: those
  // would bypass initialize-time program/context/three-journal verification.
  assert(!Object.hasOwn(options,'page'),'Private recovery page cannot be overridden.');
  return createBoundedRecoveryPageLoop({...options,page:()=>selected.tick()});
}
