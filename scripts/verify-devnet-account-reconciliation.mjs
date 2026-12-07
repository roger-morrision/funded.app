// Read-only by default. --publish explicitly persists a bounded local reward
// ledger witness; it never submits a chain transaction or changes deadlines.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import pg from 'pg';
import {Connection} from '@solana/web3.js';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {rewardLedgerPath} from '../server/reward-ledger-path.mjs';
import {buildFinalizedSolVaultWitness} from '../server/financial-vault-reconciliation-run.mjs';
import {deriveFinancialVaultRegistry,publicFinancialReconciliation} from '../server/financial-vault-reconciliation.mjs';
const args=process.argv.slice(2);
if(args.includes('--help')){
 console.log('Usage: node --env-file=.env.local scripts/verify-devnet-account-reconciliation.mjs --output evidence.json [--max-pages 10] [--page-size 100] [--concurrency 6] [--publish]\nConcurrency accepts 1–8 independent account reads. Requires an archival Devnet RPC and immutable finalized registered launch receipts. Default is read-only; --publish updates only the local reward-ledger witness.');
 process.exit(0);
}
let output=null,maxPages=10,pageSize=100,accountConcurrency=6,publish=false;
for(let i=0;i<args.length;i++){
 if(args[i]==='--publish')publish=true;
 else if(args[i]==='--output')output=args[++i];
 else if(args[i]==='--max-pages')maxPages=Number(args[++i]);
 else if(args[i]==='--page-size')pageSize=Number(args[++i]);
 else if(args[i]==='--concurrency')accountConcurrency=Number(args[++i]);
 else throw Error('Unknown reconciliation option. Use --help.');
}
assert(output,'An explicit --output artifact path is required.');
assert.equal(process.env.SOLANA_CLUSTER,'devnet');
assert(Number.isSafeInteger(maxPages)&&maxPages>=1&&maxPages<=100);
assert(Number.isSafeInteger(pageSize)&&pageSize>=1&&pageSize<=1000);
assert(Number.isSafeInteger(accountConcurrency)&&accountConcurrency>=1&&accountConcurrency<=8);
async function readRegistry(){
 const databaseUrl=process.env.FUNDED_STORE_PATH?'':process.env.DATABASE_URL_FILE
  ?(await readFile(process.env.DATABASE_URL_FILE,'utf8')).trim():process.env.DATABASE_URL;
 if(!databaseUrl)return JSON.parse(await readFile(process.env.FUNDED_STORE_PATH||resolve('data','funded-store.json'),'utf8'));
 const db=new pg.Client({connectionString:databaseUrl});await db.connect();
 try{
  await db.query('BEGIN READ ONLY');
  const rows=(await db.query("SELECT entity_key,payload FROM state_entities WHERE bucket='launches'")).rows;
  await db.query('COMMIT');return{launches:Object.fromEntries(rows.map(row=>[row.entity_key,row.payload]))};
 }finally{await db.end();}
}
const state=await readRegistry();
const rpcUrl=process.env.SOLANA_RPC_URL_FILE
 ?(await readFile(process.env.SOLANA_RPC_URL_FILE,'utf8')).trim():process.env.SOLANA_RPC_URL;
const connection=new Connection(rpcUrl,{commitment:'finalized',disableRetryOnRateLimit:true,
 fetch:(target,options)=>fetch(target,{...options,signal:AbortSignal.timeout(15000)})});
const {artifact,witness}=await buildFinalizedSolVaultWitness({state,connection,maxPages,pageSize,accountConcurrency});
const current=await readRegistry();
assert.equal(deriveFinancialVaultRegistry(current,'devnet').registryHash,witness.registryHash,'Launch registry changed during reconciliation.');
const summary=publicFinancialReconciliation(current,{financialReconciliation:witness},'devnet');
await mkdir(dirname(resolve(output)),{recursive:true});await writeFile(resolve(output),JSON.stringify({...artifact,summary},null,2)+'\n');
if(publish){
 assert(['verified','partial'].includes(summary.status),'Unavailable or stale evidence cannot be published as a trusted witness.');
 await createAutomaticRewardStore(rewardLedgerPath()).transaction(ledger=>{ledger.financialReconciliation=witness;});
}
console.log(JSON.stringify({artifact:resolve(output),published:publish,...summary}));
if(summary.status!=='verified')process.exitCode=2;
