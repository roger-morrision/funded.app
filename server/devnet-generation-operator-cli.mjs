// Explicit source-only operator entry. Never imported by an app/resident runtime.
import {provisionDevnetGenerationOperator,admitDevnetGenerationOperatorRelease} from './devnet-generation-operator.mjs';
const commands={'provision':provisionDevnetGenerationOperator,'admit-release':admitDevnetGenerationOperatorRelease};
try{if(process.argv.length!==3||!Object.hasOwn(commands,process.argv[2]))throw Error('Exact operator command required.');const result=await commands[process.argv[2]]({env:process.env});console.log(JSON.stringify({event:'devnet_generation_operator_acknowledged',...result}));}
catch{process.exitCode=1;console.error(JSON.stringify({event:'devnet_generation_operator_refused_or_unconfirmed',financialAdmission:false}));}
