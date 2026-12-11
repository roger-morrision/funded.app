import {readFile,readlink,writeFile,rename,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {posix} from 'node:path';
import {fileURLToPath} from 'node:url';

const fields=['checked','collected','settled','disbursed','settlementErrors','pendingSettlement'];
const stages=new Set(['candidates','reconciliation','settlement','disbursement','fee-read','candidate']);
const count=value=>Number.isSafeInteger(value)&&value>=0;
function requireThat(condition){if(!condition)throw Error('Invalid fee collector health state.');}
const counts=value=>Object.fromEntries(fields.map(key=>{const n=value[key]??0;requireThat(count(n));return[key,n];}));

// Bind a health probe to the actual worker, including Docker's optional init.
// /proc supplies executable, parentage and process start time; heartbeat data
// cannot choose its own expected PID or substitute a concurrent --check probe.
export async function detectFeeCollectorPid({readText=path=>readFile(path,'utf8'),readLink=readlink,
  entryPath=fileURLToPath(new URL('./run-fee-collector.mjs',import.meta.url))}={}){
  const number=value=>/^[1-9]\d*$/.test(value)&&Number.isSafeInteger(Number(value));
  const identity=async(pid,parent)=>{
    const raw=await readText(`/proc/${pid}/stat`),end=raw.lastIndexOf(') '),parts=raw.slice(end+2).trim().split(/\s+/);
    requireThat(end>0&&raw.startsWith(`${pid} (`)&&parts.length>=20&&/^[RSDTtWIKP]$/.test(parts[0])
      &&parts[1]===String(parent)&&number(parts[19]));
    return parts[19];
  };
  const worker=async(pid,parent)=>{
    try{
      const started=await identity(pid,parent),raw=await readText(`/proc/${pid}/cmdline`);
      requireThat(typeof raw==='string'&&raw.endsWith('\0'));
      const args=raw.slice(0,-1).split('\0'),cwd=await readLink(`/proc/${pid}/cwd`),exe=await readLink(`/proc/${pid}/exe`);
      requireThat(args.length>=2&&args.every(Boolean)&&!args.includes('--check')&&['node','nodejs'].includes(posix.basename(args[0]))
        &&['node','nodejs'].includes(posix.basename(exe))&&posix.isAbsolute(cwd)&&posix.isAbsolute(entryPath)
        &&posix.resolve(cwd,args[1])===entryPath);
      return started===await identity(pid,parent);
    }catch{return false;}
  };
  try{
    if(await worker(1,0))return 1;
    requireThat((await readText('/proc/1/comm')).trim()==='docker-init'&&posix.basename(await readLink('/proc/1/exe'))==='docker-init');
    const children=async()=>{
      const raw=await readText('/proc/1/task/1/children');requireThat(typeof raw==='string'&&raw.length<=1024);
      const values=raw.trim().split(/\s+/);requireThat(values.every(number)&&values.every(value=>Number(value)>1)&&new Set(values).size===values.length);
      return values;
    };
    const initial=await children(),matches=[];
    for(const child of initial)if(await worker(Number(child),1))matches.push(Number(child));
    requireThat(initial.join(' ') === (await children()).join(' '));
    return matches.length===1?matches[0]:0;
  }catch{return 0;}
}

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
