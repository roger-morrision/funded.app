import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const entries=['initialize-router.mjs','repair-router.mjs','settle-router.mjs','transfer-devnet.mjs','configure-price-signer-devnet.mjs','run-v3-buyback-worker.mjs','run-agency-buyback-worker.mjs'];
async function probe(entry){
 const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_CUSTODY_API:'true',FUNDED_API_TOKEN_FILE:'/unread-qa-token',PRICE_SIGNER_CONFIG_FILE:'/unread-qa-price-config'};
 const child=spawn(process.execPath,[`scripts/${entry}`],{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});let stderr='',stdout='',timedOut=false;child.stderr.setEncoding('utf8');child.stdout.setEncoding('utf8');child.stderr.on('data',value=>stderr+=value);child.stdout.on('data',value=>stdout+=value);child.stdin.on('error',()=>{});
 const timer=setTimeout(()=>{timedOut=true;child.kill();},4000);
 try{const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});return{code,stderr,stdout,timedOut};}finally{clearTimeout(timer);child.stdin.destroy();}
}
test('selected legacy CLIs exit before open stdin or private file configuration', {timeout:12000},async()=>{
 const results=await Promise.all(entries.map(async entry=>({entry,...await probe(entry)})));
 for(const result of results){assert.equal(result.timedOut,false,`${result.entry} waited for stdin or network`);assert.equal(result.code,1,result.entry);assert.match(result.stderr,/DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE/,result.entry);assert.equal(result.stdout,'',result.entry);}
});
