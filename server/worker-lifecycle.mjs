import {processLifecycle} from './process-lifecycle.mjs';

export function createWorkerLifecycle({name,group='worker',lifecycle=processLifecycle,
  scheduleTimeout=setTimeout,scheduleInterval=setInterval,cancelTimeout=clearTimeout,cancelInterval=clearInterval}){
  let stopped=false,failed=false;
  const timeouts=new Set(),intervals=new Set(),active=new Set();
  const controller={
    run(work){
      if(stopped)return Promise.resolve(false);
      let scope;
      const pending=lifecycle.runRoot({group,name,fatal:true},accepted=>{scope=accepted;return work(accepted);});
      const complete=pending.then(async()=>{await scope?.drain();},async()=>{if(scope)failed=true;await scope?.drain();}).catch(()=>{failed=true;});
      active.add(complete);void complete.then(()=>active.delete(complete));
      return pending;
    },
    timeout(work,ms){
      if(stopped)return;
      let handle;
      handle=scheduleTimeout(()=>{timeouts.delete(handle);const pending=controller.run(work);void pending.catch(()=>{});return pending;},ms);
      timeouts.add(handle);return handle;
    },
    interval(work,ms){
      if(stopped)return;
      const handle=scheduleInterval(()=>{const pending=controller.run(work);void pending.catch(()=>{});return pending;},ms);
      intervals.add(handle);return handle;
    },
    cancelTimeout(handle){timeouts.delete(handle);cancelTimeout(handle);},
    stop(){
      if(stopped)return;stopped=true;
      for(const handle of timeouts)cancelTimeout(handle);
      for(const handle of intervals)cancelInterval(handle);
      timeouts.clear();intervals.clear();
    },
    async drain(){
      while(active.size)await Promise.all([...active]);
      if(failed)throw Object.assign(new Error('Worker completion unconfirmed.'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
    },
    get stopped(){return stopped;},
  };
  return controller;
}
