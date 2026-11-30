// Pace starts globally while allowing ready interactive reads past a history
// request waiting for its method budget. Aging prevents history starvation.
export function createRpcStartQueue({maxConcurrent,minIntervalMs,blockIntervalMs,sendIntervalMs,
  maxQueue,maxQueueWaitMs,now=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms)),onStart=()=>{},onReject=()=>{}}){
  let active=0,running=false,nextAt=0,nextBlockAt=0,nextSendAt=0;
  const queue=[];
  if(![maxConcurrent,maxQueue,maxQueueWaitMs].every(value=>Number.isInteger(value)&&value>0)
    ||![minIntervalMs,blockIntervalMs,sendIntervalMs].every(value=>Number.isFinite(value)&&value>=0))throw Error('Invalid RPC queue limits.');
  const readyAt=row=>Math.max(nextAt,row.method==='getBlock'?nextBlockAt:0,row.method==='sendTransaction'?nextSendAt:0);
  const priority=row=>now()-row.at>=2000?0:['getBlock','getTransaction','getSignaturesForAddress','getProgramAccounts','getTokenLargestAccounts'].includes(row.method)?2:1;
  async function pump(){
    if(running)return;running=true;
    try{
      while(queue.length&&active<maxConcurrent){
        for(let i=queue.length-1;i>=0;i--)if(now()-queue[i].at>=maxQueueWaitMs){const [row]=queue.splice(i,1);onReject();row.resolve(null);}
        if(!queue.length)break;
        const eligible=queue.filter(row=>readyAt(row)<=now());
        if(!eligible.length){await wait(Math.min(25,Math.max(1,Math.min(...queue.map(readyAt))-now())));continue;}
        eligible.sort((a,b)=>priority(a)-priority(b)||a.at-b.at);
        const row=eligible[0];queue.splice(queue.indexOf(row),1);active++;
        nextAt=now()+minIntervalMs;
        if(row.method==='getBlock')nextBlockAt=now()+blockIntervalMs;
        if(row.method==='sendTransaction')nextSendAt=now()+sendIntervalMs;
        onStart(now()-row.at);
        let released=false;row.resolve(()=>{if(released)return;released=true;active--;void pump();});
      }
    }finally{running=false;}
  }
  return {
    acquire(method){
      if(queue.length+active>=maxQueue){onReject();return Promise.resolve(null);}
      return new Promise(resolve=>{queue.push({method,at:now(),resolve});void pump();});
    },
    stats:()=>({active,waiting:queue.length}),
  };
}
