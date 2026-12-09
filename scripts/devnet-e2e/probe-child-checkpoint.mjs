// An unresolved promise does not keep Node alive after RPC handles close.
// Keep the accepted-send checkpoint alive until the controller terminates it.
export const waitForProbeTermination=()=>new Promise(()=>{setInterval(()=>{},1000);});
