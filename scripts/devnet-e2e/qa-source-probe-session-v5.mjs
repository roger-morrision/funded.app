// Fixed parent session. Children are exclusively the four initial preattested handles.
import assert from'node:assert/strict';import{requireQaInertBinding,finishQaInertSession}from'./qa-source-inert-v5.mjs';import{runBuybackWorkerProbe}from'./buyback-worker-probe.mjs';
const exact=(v,k)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join(',')===[...k].sort().join(','));
export async function serveQaSourceProbe({binding,emit}){
 const initial=requireQaInertBinding(binding,{role:'qa-buyback-parent',mode:'fresh'}),d=initial.manifest.descriptor;let prepared=null,executed=false,closed=false,busy=false,last=0,buffer='';
 function close(){if(closed)return;closed=true;process.removeListener('message',receive);process.stdin.pause();void finishQaInertSession(binding).catch(()=>{process.exitCode=1;});}
 async function request(frame){exact(frame,['version','type','id','action','parameters']);assert(frame.version===1&&frame.type==='probe'&&Number.isInteger(frame.id)&&frame.id===last+1&&frame.id<=3&&!busy&&!closed);last=frame.id;busy=true;let accounted=false;
  try{assert(['prepare','run','recover'].includes(frame.action));requireQaInertBinding(binding,{role:'qa-buyback-parent',mode:frame.action==='recover'?'retention':'fresh'});let value;
   if(frame.action==='prepare'){assert(!prepared&&!executed);exact(frame.parameters,['source','qaArtifact','directory','vaultCap']);const p=frame.parameters;assert(typeof p.source==='string'&&typeof p.qaArtifact==='string'&&typeof p.directory==='string'&&/^[1-9]\d*$/.test(p.vaultCap)&&BigInt(p.vaultCap)<=5000000n);prepared=await runBuybackWorkerProbe({prepare:true,mint:d.mint,source:p.source,'qa-artifact':p.qaArtifact,directory:p.directory,deadline:d.deadlineAt,'authority-cap':'5000000','vault-cap':p.vaultCap,'one-fresh-signing-lifetime':true},{binding});value=prepared;}
   else{exact(frame.parameters,['plan','digest']);assert(prepared&&!executed&&frame.parameters.plan===prepared.planPath&&frame.parameters.digest===prepared.digest);executed=true;value=await runBuybackWorkerProbe({[frame.action]:true,plan:prepared.planPath,digest:prepared.digest},{binding});}
   busy=false;accounted=true;emit({type:'probe-result',id:frame.id,action:frame.action,ok:true,value});if(frame.action!=='prepare')close();
  }catch{emit({type:'probe-result',id:frame.id,action:frame.action,ok:false,error:'REFUSED'});close();process.exitCode=1;}finally{if(!accounted)busy=false;}
 }
 function receive(frame){void request(frame).catch(()=>{emit({type:'probe-refused'});close();process.exitCode=1;});}
 process.on('message',receive);if(!process.send){process.stdin.on('data',chunk=>{buffer+=chunk.toString('utf8');if(Buffer.byteLength(buffer)>65536){close();process.exitCode=1;return;}let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{receive(JSON.parse(line));}catch{close();process.exitCode=1;}}});process.stdin.on('end',()=>{if(!busy)close();});process.stdin.resume();}process.on('disconnect',()=>{if(!busy)close();});emit({type:'probe-ready',caseId:d.caseId,manifestHash:initial.manifestHash});
}
