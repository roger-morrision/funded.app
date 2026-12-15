// Test-only observer for the exact maintained security runner. Its inventory,
// required-case accounting and pass/fail decisions remain unchanged.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function runW9SecurityTests({w9DeadlineOnly=false,...options}){
 assert.equal(typeof w9DeadlineOnly,'boolean');
 const source=await readFile(new URL('../../scripts/security-tests.mjs',import.meta.url),'utf8');
 const boundary='for await (const { type, data } of run({ files, concurrency:false })) {';
 assert.equal(source.split(boundary).length,2,'W9 observer requires the exact runner event boundary.');
 const observer=`
      if (type === 'test:diagnostic' && data.message?.startsWith('W9_HANDOFF ')) console.error(data.message);
      if (type === 'test:fail') {
        const causes=[];let error=data.details?.error;
        for(let depth=0;error&&depth<4;depth++,error=error.cause)
          causes.push({name:error.name,code:error.code,stack:String(error.stack||error.message||error).slice(0,8192)});
        console.error('W9_TEST_FAILURE '+JSON.stringify({name:data.name,durationMs:data.details?.duration_ms,causes}));
      }
 `;
 let instrumented=source.replace(boundary,boundary+observer);
 if(w9DeadlineOnly)instrumented=instrumented.replace('run({ files, concurrency:false })',()=>
  "run({ files, concurrency:false, testNamePatterns:['^launch browser handoff uses authenticated private setup and recovers the same terminal after app restart$'] })");
 const {runSecurityTests}=await import('data:text/javascript;base64,'+Buffer.from(instrumented).toString('base64'));
 return runSecurityTests(options);
}
