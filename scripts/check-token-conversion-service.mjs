import {runSecurityTests} from './security-tests.mjs';
const result=await runSecurityTests({root:process.cwd(),inventory:'config/token-conversion-service-tests.json'});
process.stdout.write(JSON.stringify(result,null,2)+'\n');
// Required names are derived from the validated inventory. Preserve the
// existing coverage floor while allowing explicit lifecycle cases to grow it.
if(!result.success||result.required<30||result.requiredPassed!==result.required)process.exitCode=1;
