import {writeFile,rename,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

const fields=['checked','collected','settled','disbursed','settlementErrors','pendingSettlement'];
const stages=new Set(['candidates','reconciliation','settlement','disbursement','fee-read','candidate']);
const count=value=>Number.isSafeInteger(value)&&value>=0;
function requireThat(condition){if(!condition)throw Error('Invalid fee collector health state.');}
const counts=value=>Object.fromEntries(fields.map(key=>{const n=value[key]??0;requireThat(count(n));return[key,n];}));

// Operational progress is not financial authorization or evidence of completion.
// Publish only after actual bounded work; there is deliberately no alive timer.
export async function writeFeeCollectorHeartbeat(path,row,assertRunning){
  const temporary=`${path}.${process.pid}.${randomUUID()}.tmp`;
  try{
    assertRunning();await writeFile(temporary,JSON.stringify(row),{flag:'wx',mode:0o600});
    assertRunning();await rename(temporary,path);
  }finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}

export function createFeeCollectorHealthRecorder({path,build,pid=process.pid,cluster,lifecycle,now=Date.now,
  persist=writeFeeCollectorHeartbeat}){
  requireThat(cluster==='devnet'&&/^[a-f0-9]{40}$/.test(String(build))&&Number.isSafeInteger(pid)&&pid>0);
  let lastCompletedTick=null,tickStartedAt=null,completedStageCount=0,previous=counts({}),degradedSinceCompletion=false;
  function clock(){const at=now();requireThat(Number.isSafeInteger(at)&&at>=0);return new Date(at).toISOString();}
  function nextCounts(value){const result=counts(value);for(const key of fields)
    if(key!=='pendingSettlement')requireThat(result[key]>=previous[key]);return result;}
  async function publish(status,stage,value,completed=false){
    lifecycle.assertRunning();requireThat(tickStartedAt!==null);const at=clock(),statistics=nextCounts(value);
    requireThat(Date.parse(at)>=Date.parse(tickStartedAt));
    const nextCompleted=completed?{status,at,...statistics}:lastCompletedTick;
    const row={version:1,role:'fee-collector',build,pid,cluster,status,at,tickStartedAt,
      completedStageCount:completedStageCount+(stage?1:0),stage,...statistics,lastCompletedTick:structuredClone(nextCompleted)};
    await persist(path,row,()=>lifecycle.assertRunning());
    previous=statistics;completedStageCount=row.completedStageCount;lastCompletedTick=nextCompleted;
    return row;
  }
  return{
    beginTick(){lifecycle.assertRunning();tickStartedAt=clock();completedStageCount=0;previous=counts({});},
    async progress(stage,value={}){
      requireThat(stages.has(stage));const errors=counts(value).settlementErrors;
      if(errors)degradedSinceCompletion=true;
      return publish(degradedSinceCompletion?'degraded':'in-progress',stage,value);
    },
    async complete(value={}){
      requireThat(completedStageCount>0);const errors=counts(value).settlementErrors;
      const row=await publish(errors?'degraded':'ready',null,value,true);
      degradedSinceCompletion=errors>0;return row;
    },
    async fail(){
      degradedSinceCompletion=true;
      if(tickStartedAt===null)tickStartedAt=clock();
      return publish('degraded',null,{...previous,settlementErrors:Math.max(1,previous.settlementErrors)});
    }
  };
}

export function assessFeeCollectorHealth(row,{build,cluster,expectedPid=1,now=Date.now(),intervalMs=60_000,isAlive=()=>false}){
  if(cluster!=='devnet'||row?.version!==1||row.role!=='fee-collector'||row.cluster!==cluster
    ||!/^[a-f0-9]{40}$/.test(String(build))||row.build!==build||row.pid!==expectedPid
    ||!Number.isSafeInteger(row.pid)||row.pid<=0||!isAlive(row.pid)
    ||!Number.isSafeInteger(now)||!Number.isFinite(intervalMs)||intervalMs<60_000
    ||!fields.every(key=>count(row[key]))||row.settlementErrors!==0
    ||!count(row.completedStageCount)||row.completedStageCount===0)return false;
  const at=Date.parse(row.at),start=Date.parse(row.tickStartedAt);
  if(!Number.isFinite(at)||!Number.isFinite(start)||start>at||at>now||now-at>intervalMs*2+30_000)return false;
  const completed=row.lastCompletedTick;
  if(completed!==null&&(!completed||completed.status!=='ready'||completed.settlementErrors!==0
    ||!fields.every(key=>count(completed[key]))||!Number.isFinite(Date.parse(completed.at))||Date.parse(completed.at)>at))return false;
  if(row.status==='ready')return completed?.at===row.at&&row.stage===null;
  return row.status==='in-progress'&&stages.has(row.stage);
}
