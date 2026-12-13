import {processLifecycle} from './process-lifecycle.mjs';

export const STARTUP_ADMISSION_GROUPS=Object.freeze(['http','worker','maintenance','feed']);

export function createStartupSignalFence(signals,lifecycle=processLifecycle){
  let pendingSignal;
  const handlers=new Map();
  for(const signal of ['SIGTERM','SIGINT']){
    const handler=()=>{
      if(pendingSignal)return;
      pendingSignal=signal;
      lifecycle.sealRoots(STARTUP_ADMISSION_GROUPS);
    };
    handlers.set(signal,handler);
    signals.on(signal,handler);
  }
  function release(){
    for(const [signal,handler] of handlers)signals.removeListener(signal,handler);
  }
  return {
    get signal(){return pendingSignal;},
    release,
    handoff(stop){
      // The recipient has installed its handlers before releasing this fence.
      release();
      if(pendingSignal)stop(pendingSignal);
    },
  };
}

// Imported first by the API entrypoint, before any startup worker is created.
export const processStartupSignalFence=createStartupSignalFence(process);
