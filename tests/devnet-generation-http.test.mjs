import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import {createV3CreatorSettlementRoutes} from '../server/routes/v3-creator-settlement.mjs';
import {createV3RewardFundingRoutes} from '../server/routes/v3-reward-funding.mjs';
import {createKeeperCollectionRoutes} from '../server/routes/keeper-collection.mjs';
import {createV3RecipientBatchRoutes} from '../server/routes/v3-recipient-batch-claims.mjs';
import {createV3CategoryBatchRoutes} from '../server/routes/v3-category-batch-disbursement.mjs';
import {createV3XClaimRoutes} from '../server/routes/v3-x-claims.mjs';
import {createXBatchClaimJobs} from '../server/routes/v3-x-batch-claim-jobs.mjs';
import {createV3BuybackRoutes} from '../server/routes/v3-buyback.mjs';
import {createAirdropsRoutes} from '../server/routes/airdrops.mjs';
import {createTradeFinancialWakeRoutes} from '../server/routes/trade-financial-wakeup.mjs';
import {createAdminRoutes} from '../server/routes/admin.mjs';
import {admitGenerationHttpSources} from '../server/devnet-generation-http.mjs';
const mint=String(Keypair.fromSeed(new Uint8Array(32).fill(31)).publicKey),program=String(Keypair.fromSeed(new Uint8Array(32).fill(32)).publicKey),signature=bs58.encode(new Uint8Array(64).fill(33));
function fixture(){
 const calls={custody:0,writes:0,jobs:0},replies=[];const generation={requireSource(){calls.jobs++;return{};},assertCurrent(){return true;},publicDescriptor(){return{financialAdmission:true};}};
 const state={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creator:mint,creatorWallet:mint,pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:program,router:mint}}},collections:{},v3Settlements:{},alerts:{}};
 const store={read:async()=>state,readLaunch:async key=>state.launches[key],update:async work=>{calls.writes++;return work(state);}};
 const env={FUNDED_V3_FEE_ROUTER_PROGRAM_ID:program,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),FUNDED_V3_SETTLEMENT_ENABLED:'true',FUNDED_V3_AUTO_SETTLEMENT_ENABLED:'true',FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_COMMUNITY_FUNDING_ENABLED:'true',CORS_ORIGIN:'https://fixture.invalid'};
 const deps={store,generation,env,solanaCluster:'devnet',solanaRpcUrl:'https://rpc.invalid',requireAuthorized:()=>true,originAllowed:()=>true,programAllowed:()=>true,body:async()=>({mint,collectionSignature:signature,signature,action:'community-funding'}),respond:(_res,status,body)=>replies.push({status,body}),v3AuthorityKeypair:()=>{calls.custody++;return Keypair.fromSeed(new Uint8Array(32).fill(34));},fetchPump:async()=>{calls.jobs++;return[];},normalizePumpToken:x=>x,collectPumpCreatorFees:async()=>{calls.custody++;throw Error('Financial primitive reached');},connectionFactory:()=>{calls.jobs++;throw Error('Native preparation reached');}};
 return{calls,replies,deps};
}
test('HTTP body token and internal funding branches reject copied generation before custody jobs or writes',async()=>{
 const cases=[[createV3CreatorSettlementRoutes,`/api/tokens/${mint}/v3-settlement/${signature}`],[createV3CreatorSettlementRoutes,'/api/keeper/settle-v3'],[createV3RewardFundingRoutes,`/api/tokens/${mint}/v3-community-funding/${signature}`],[createV3RewardFundingRoutes,'/api/keeper/disburse-v3'],[createKeeperCollectionRoutes,'/api/indexer/sync'],[createKeeperCollectionRoutes,'/api/keeper/collect'],[createKeeperCollectionRoutes,'/api/keeper/reconcile-v3-collection']];
 for(const[factory,path]of cases){const f=fixture();await factory(f.deps)({method:'POST'}, {},new URL(path,'https://fixture.invalid'));assert.equal(f.replies.at(-1)?.status,503,path);assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0},path);assert.equal(f.replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',path);}
});
test('HTTP generation gates preserve authorization before source admission and ordinary inactive response contracts',async()=>{
 const denied=fixture();denied.deps.requireAuthorized=(_req,res)=>{denied.deps.respond(res,401,{error:'Unauthorized'});return false;};
 await createKeeperCollectionRoutes(denied.deps)({method:'POST'},{},new URL('/api/keeper/collect','https://fixture.invalid'));assert.equal(denied.replies.at(-1).status,401);assert.deepEqual(denied.calls,{custody:0,writes:0,jobs:0});
 const inactive=fixture();delete inactive.deps.generation;inactive.deps.env.FUNDED_V3_SETTLEMENT_ENABLED='false';await createV3CreatorSettlementRoutes(inactive.deps)({method:'POST'},{},new URL('/api/keeper/settle-v3','https://fixture.invalid'));assert.equal(inactive.replies.at(-1).status,503);assert.equal(inactive.replies.at(-1).body.error,'V3 settlement is not activated.');assert.deepEqual(inactive.calls,{custody:0,writes:0,jobs:0});
});
test('batch recipient internal X category and X job requests require generation before financial admission',async()=>{
 const cases=[[createV3RecipientBatchRoutes,`/api/tokens/${mint}/v3-creator-wallet-claim-batch`,false],[createV3RecipientBatchRoutes,`/api/tokens/${mint}/v3-x-funding-batch`,true],[createV3CategoryBatchRoutes,'/api/keeper/disburse-v3-batch',false],[createV3XClaimRoutes,`/api/tokens/${mint}/v3-x-claim/${signature}/prepare`,false],[createV3XClaimRoutes,`/api/tokens/${mint}/v3-x-claim-batch/execute`,false]];
 for(const[factory,path,internalX]of cases){const f=fixture();Object.assign(f.deps.env,{FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_X_CLAIMS_ENABLED:'true'});Object.assign(f.deps,{internalX,jobWaitMs:1,referralSession:async()=>({wallet:mint,expiresAt:Date.now()+60000}),xSession:async()=>({user:{id:'123'}})});const req={method:'POST',url:path,internalInput:{xUserId:'123',sources:[signature]}};await factory(f.deps)(req,{},new URL(path,'https://fixture.invalid'));assert.equal(f.replies.at(-1)?.status,503,path);assert.equal(f.replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',path);assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0},path);}
});
test('buyback onchain aggregate airdrop preparation and trade wake cannot bypass active source admission',async()=>{
 const cases=[...[signature,'aggregate','onchain'].map(source=>[createV3BuybackRoutes,`/api/tokens/${mint}/v3-buyback/${source}`]),...[false,true].map(qa=>[createAirdropsRoutes,'/api/airdrops/claims/prepare'+(qa?'-qa':'')]),[createTradeFinancialWakeRoutes,'/api/trades/finalized']];
 for(const[factory,path]of cases){const f=fixture();Object.assign(f.deps.env,{FUNDED_V3_BUYBACK_ENABLED:'true',FUNDED_V3_BUYBACK_AGGREGATION_ENABLED:'true',FUNDED_V3_BUYBACK_LOOKUP_TABLE:program});const state=await f.deps.store.read();state.launches[mint].communityAirdrop={reservedTokens:100};state.communityReserveReceipts={[mint]:{signature}};f.deps.store.chargeRpcRate=async()=>true;Object.assign(f.deps,{clientKey:()=> 'fixture',rewardStore:{read:async()=>({})},body:async()=>({mint,wallet:mint,signature,migrationSignature:signature}),communityClaimService:async()=>{f.calls.jobs++;return{prepare:async()=>{f.calls.writes++;return{mint,manifest:{leaves:[],totalAmount:'100'}};}};}});const handler=factory(f.deps);await(typeof handler==='function'?handler:handler.handle)({method:'POST',headers:{origin:'https://fixture.invalid'}},{},new URL(path,'https://fixture.invalid'));assert.equal(f.replies.at(-1)?.status,503,path);assert.equal(f.replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',path);assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0},path);}
});
test('admin residual source preflight rejects copied admission without consuming confirmation or reaching residual work',async()=>{
 for(const action of ['review','approve','transfer']){const f=fixture();f.deps.env.PUBLIC_APP_URL='https://fixture.invalid';f.deps.env.FUNDED_ADMIN_WALLETS=mint;f.deps.adminJwt={read:()=>({jti:'fixture',wallet:mint,expiresAt:Date.now()+60000})};f.deps.automaticRewardStore={read:async()=>({})};f.deps.body=async()=>({mint,kind:'creator-wallet',collectionSignature:signature,residualPlanHash:'a'.repeat(64),expectedHash:'a'.repeat(64)});const req={method:'POST',headers:{origin:'https://fixture.invalid'},socket:{remoteAddress:'127.0.0.1'}};await createAdminRoutes(f.deps)(req,{setHeader(){}},new URL('/api/admin/v3-allocations/'+action,'https://fixture.invalid'));assert.equal(f.replies.at(-1)?.status,503,action);assert.equal(f.replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE',action);assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0},action);}
});
test('keeper candidates refuse unowned selection while exact X job status remains observational',async()=>{
 const f=fixture();await createKeeperCollectionRoutes(f.deps)({method:'GET'},{},new URL('/api/keeper/collection-candidates','https://fixture.invalid'));assert.equal(f.replies.at(-1)?.status,503);assert.equal(f.replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE');assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0});
 const status=fixture();const jobs=createXBatchClaimJobs({...status.deps,env:{...status.deps.env,FUNDED_V3_X_CLAIMS_ENABLED:'true'},xSession:async()=>({user:{id:'123'}}),referralSession:async()=>({wallet:mint,expiresAt:Date.now()+60000}),sessionsCurrent:async()=>true,receivingWalletCurrent:async()=>true,claimBody:async()=>({expectedReceivingWallet:mint}),executeBatch:async()=>{status.calls.jobs++;}});await jobs.handleBatchJob({method:'POST'},{},new URL(`/api/tokens/${mint}/v3-x-claim-batch/status`,'https://fixture.invalid'));assert.equal(status.replies.at(-1).status,409);assert.equal(status.replies.at(-1).body.code,'X_WALLET_CLAIM_PENDING');assert.equal(status.replies.at(-1).body.originalOnly,true);assert.deepEqual(status.calls,{custody:0,writes:0,jobs:0});
});
test('selected policy without initialized owner rejects explicit optout before lazy body or store access',async()=>{
 const keys=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','SOLANA_CLUSTER','VITE_SOLANA_CLUSTER'],saved=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 try{Object.assign(process.env,{FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet'});for(const generation of [undefined,null,false,{}]){let reads=0;const replies=[];assert.equal(await admitGenerationHttpSources({generation,store:{get read(){reads++;throw Error('Store touched');}},mints:[mint],req:{method:'POST'},url:{pathname:'/api/keeper/collect'},readInput:()=>{reads++;throw Error('Body touched');},respond:(_res,status,body)=>replies.push({status,body}),res:{}}),false);assert.equal(reads,0);assert.equal(replies.at(-1).status,503);assert.equal(replies.at(-1).body.code,'DEVNET_GENERATION_HTTP_SOURCE_UNAVAILABLE');}}
 finally{for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
test('inactive preflight preserves lazy body ownership and admin authentication before any source preflight',async()=>{
 let reads=0;assert.equal(await admitGenerationHttpSources({mints:[mint],readInput:()=>{reads++;throw Error('Inactive body touched');},respond:()=>assert.fail('Inactive preflight responded')}),true);assert.equal(reads,0);
 const f=fixture();f.deps.env.PUBLIC_APP_URL='https://fixture.invalid';f.deps.adminJwt={read:()=>null};await createAdminRoutes(f.deps)({method:'POST',headers:{origin:'https://fixture.invalid'},socket:{remoteAddress:'127.0.0.1'}},{setHeader(){}},new URL('/api/admin/v3-allocations/review','https://fixture.invalid'));assert.equal(f.replies.at(-1).status,401);assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0});
});

test('admin residual malformed body keeps ordinary verification error handling before admission',async()=>{
 for(const selected of [false,true]){
  const f=fixture();if(!selected)delete f.deps.generation;
  f.deps.env.PUBLIC_APP_URL='https://fixture.invalid';f.deps.adminJwt={read:()=>({jti:'fixture',wallet:mint,expiresAt:Date.now()+60000})};
  let reads=0;f.deps.body=async()=>{reads++;throw Object.assign(new Error('Malformed request body'),{status:400});};
  await createAdminRoutes(f.deps)({method:'POST',headers:{origin:'https://fixture.invalid'},socket:{remoteAddress:'127.0.0.1'}},{setHeader(){}},new URL('/api/admin/v3-allocations/review','https://fixture.invalid'));
  assert.equal(reads,1);assert.equal(f.replies.at(-1)?.status,400);assert.equal(f.replies.at(-1).body.error,'Malformed request body');assert.deepEqual(f.calls,{custody:0,writes:0,jobs:0});
 }
});
