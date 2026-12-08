// Internal Devnet-only operator: inspect/export are read-only; arm is explicit
// durable QA budget initialization, never a wallet signature or transfer.
import assert from 'node:assert/strict';import {readFile,writeFile} from 'node:fs/promises';
import pg from 'pg';import {Connection,PublicKey} from '@solana/web3.js';
import {createPostgresStore} from '../../server/postgres-store.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';import {rewardLedgerPath} from '../../server/reward-ledger-path.mjs';
import {initializeCommunityMintBudget} from '../../server/community-mint-budget.mjs';
import {readCommunityReserveStatus} from '../../server/community-reserve-status.mjs';import {readProgramDataEvidence} from '../../server/automatic-reward-chain.mjs';
import {PROGRAM_ID,PROGRAM_DATA_SHA256,DEVNET_GENESIS_HASH} from './config.mjs';
process.on('uncaughtException',error=>{console.error(String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]'));process.exit(1);});
const [mode,revision,output,independentArchivePath]=process.argv.slice(2),mint='BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB',authority='7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y';
assert(['arm','inspect','export'].includes(mode)&&/^[a-f0-9]{40}$/.test(revision||'')&&output);assert.equal(process.env.SOLANA_CLUSTER,'devnet');
assert.equal(process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,PROGRAM_ID);assert.equal(process.env.FUNDED_V3_PROGRAM_DATA_SHA256,PROGRAM_DATA_SHA256);
const connection=new Connection(process.env.SOLANA_RPC_URL,{commitment:'finalized',disableRetryOnRateLimit:true});assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
const program=await readProgramDataEvidence(connection,new PublicKey(PROGRAM_ID));assert(program.account?.executable&&program.sha256===PROGRAM_DATA_SHA256);
const url=(await readFile(process.env.DATABASE_URL_FILE,'utf8')).trim();
async function readSelected(){const client=new pg.Client({connectionString:url});await client.connect();try{await client.query('BEGIN READ ONLY');const result=await client.query("SELECT bucket,entity_key,payload FROM state_entities WHERE (bucket='launches' AND entity_key=$1) OR (bucket='communityExecutions' AND (entity_key LIKE $2 OR entity_key='__mint_budgets_v1'))",[mint,`community:${mint}:%`]);await client.query('COMMIT');return result.rows;}finally{await client.end();}}
let rows=await readSelected(),launch=rows.find(r=>r.bucket==='launches')?.payload;assert(launch?.onchainVerified&&launch.cluster==='devnet'&&launch.pumpFeeRoute?.programId===PROGRAM_ID);
assert.equal(launch.creatorWallet,'8ZCtLWxvBGwniEgybr1k89wS9NSaKrgxF4kPDvGvn1Wk');assert.equal(launch.communityAirdrop?.claim?.windowDays,30);assert.equal(Number(launch.communityAirdrop.reservedTokens),30000000);
if(mode==='arm'){
 assert.equal(process.env.FUNDED_COMMUNITY_ACCEPTANCE_ARM,mint,'Explicit selected-mint internal QA budget initialization required.');
 const reserve=await readCommunityReserveStatus({connection,programId:PROGRAM_ID,authority,fundingAuthority:launch.creatorWallet,mint,reservedTokens:30000000,fundingSignature:launch.communityAirdrop.reserve.signature,expectedEligibilityMint:'C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64'});
 assert(reserve.verified&&reserve.status==='funded');const ledger=await createAutomaticRewardStore(rewardLedgerPath()).read();assert(!ledger.communityDrops?.[mint]);
 const store=createPostgresStore(url);try{await initializeCommunityMintBudget({store,connection,cluster:'devnet',mint,authority,programId:PROGRAM_ID,approvedHash:PROGRAM_DATA_SHA256,limitLamports:'50000000'});}finally{await store.close();}rows=await readSelected();
}
const budget=rows.find(r=>r.entity_key==='__mint_budgets_v1')?.payload?.[mint];assert(budget?.limitLamports==='50000000'&&budget.authority===authority);
const report={readOnly:mode!=='arm',operation:mode,deployedRevision:revision,checkedAt:new Date().toISOString(),mint,budget};
if(mode==='export'){
 assert(independentArchivePath);const ledger=await createAutomaticRewardStore(rewardLedgerPath()).read();report.record=ledger.communityDrops?.[mint];assert(report.record?.openingSignature);
 report.launch=launch;report.executions=rows.filter(r=>r.bucket==='communityExecutions'&&r.entity_key.startsWith(`community:${mint}:`)).map(r=>r.payload);
 report.expectedProgramId=PROGRAM_ID;report.expectedHash=PROGRAM_DATA_SHA256;report.independentArchivePath=independentArchivePath;
}
await writeFile(output,JSON.stringify(report,null,2));console.log(JSON.stringify({operation:mode,mint,deployedRevision:revision,capLamports:budget.limitLamports,output}));
