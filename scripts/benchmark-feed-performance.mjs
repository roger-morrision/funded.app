import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {resolve,dirname} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {installLiveData} from '../server/live/install.mjs';

const baselineRevision=execFileSync('git',['rev-parse',process.env.FUNDED_BENCHMARK_BASE||'HEAD'],{encoding:'utf8'}).trim();
const baseline=path=>execFileSync('git',['show',`${baselineRevision}:${path}`],{encoding:'utf8'});
const moduleUrl=(source,path)=>'data:text/javascript;base64,'+Buffer.from(source.replace(/from\s+(['"])([^'"]+)\1/g,
  (_match,_quote,target)=>`from ${JSON.stringify(target.startsWith('node:')||target.startsWith('data:')?target:(target.startsWith('.')?pathToFileURL(resolve(dirname(path),target)).href:import.meta.resolve(target)))}`)).toString('base64');
const hubUrl=moduleUrl(baseline('server/live/hub.mjs'),'server/live/hub.mjs');
const beforeSource=baseline('server/live/install.mjs').replace("'./hub.mjs'",JSON.stringify(hubUrl));
const {installLiveData:before}=await import(moduleUrl(beforeSource,'server/live/install.mjs'));
async function benchmark(install){
  let reads=0;const server=createServer();
  const handle=install({server,handle:async(_req,res)=>{reads++;await new Promise(r=>setTimeout(r,30));res.writeHead(200,{'content-type':'application/json'});res.end('{"price":100}');}});
  server.on('request',(req,res)=>{void handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
  const url=`http://127.0.0.1:${server.address().port}/api/market/sol-usd`;
  try{
    const times=[];
    const burst=async()=>Promise.all(Array.from({length:20},async()=>{const started=performance.now();const response=await fetch(url);await response.text();if(!response.ok)throw Error('Benchmark request failed');times.push(performance.now()-started);}));
    await burst();const coldUpstreamReads=reads;
    times.length=0;await burst();times.sort((a,b)=>a-b);
    return{coldRequests:20,coldUpstreamReads,warmRequests:20,warmAdditionalUpstreamReads:reads-coldUpstreamReads,warmP50Ms:Math.round(times[9]),warmP95Ms:Math.round(times[18])};
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
const result={checkedAt:new Date().toISOString(),node:process.version,scope:'local-only synthetic 30ms upstream; not deployed latency or financial acceptance',baselineRevision,before:await benchmark(before),after:await benchmark(installLiveData)};
console.log(JSON.stringify(result,null,2));
if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(result,null,2)+'\n');
