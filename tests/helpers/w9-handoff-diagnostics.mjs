// Bounded test-only timing. Never record request bodies, headers or wire bytes.
import {performance} from 'node:perf_hooks';

export function handoffDiagnostics(t){
 const start=performance.now(),events=[];
 const record=(stage,facts={})=>{
  if(events.length===96)events.shift();
  events.push({ms:Math.round((performance.now()-start)*100)/100,stage,...facts});
 };
 const begin=(stage,facts={})=>{
  const at=performance.now();record(stage+':start',facts);
  return (result={})=>record(stage+':end',{durationMs:Math.round((performance.now()-at)*100)/100,...result});
 };
 const run=async(stage,work)=>{
  const end=begin(stage);
  try{const result=await work();end();return result;}
  catch(error){
   // This wrapper surrounds the handoff assertion only; native data is never
   // interpolated into the trace. TAP retains the original error/cause stack.
   end({errorName:error.name,errorCode:error.code??null});throw error;
  }
 };
 t.after(()=>t.diagnostic('W9_HANDOFF '+JSON.stringify(events)));
 return {record,begin,run};
}
