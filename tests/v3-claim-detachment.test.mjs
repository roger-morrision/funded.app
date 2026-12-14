import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {setImmediate as turn} from 'node:timers/promises';
import {Keypair,Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {readJsonBody} from '../server/request-body.mjs';
import {createV3RecipientBatchRoutes} from '../server/routes/v3-recipient-batch-claims.mjs';
import {createV3RewardFundingRoutes} from '../server/routes/v3-reward-funding.mjs';
import {createV3XClaimRoutes} from '../server/routes/v3-x-claims.mjs';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';
import {createV3Routes} from '../server/routes/v3-routes.mjs';
import {rewardAddresses} from '../server/automatic-reward-chain.mjs';
import {walletPaying} from '../src/features/shared/wallet-claim.js';

const key=n=>Keypair.fromSeed(Buffer.alloc(32,n));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
function fixture({batch=false,x=false,body=req=>readJsonBody(req,{timeoutMs:30,maxBytes:3000})}={}){
 const wallet=key(1),authority=key(2),mint=String(key(3).publicKey),programId=String(key(4).publicKey),router=String(key(5).publicKey);
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:String(wallet.publicKey),pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(authority.publicKey)},feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0}}}};
 if(x){launch.xUserId='123';launch.feeDistribution.creatorDirected.shares={creatorWalletPercent:50,holderAirdropPercent:0,solClaimPercent:30};launch.feeDistribution.creatorDirected.recipients={xAccount:'@fixture'};}
 let state={launches:{[mint]:launch},collections:{},v3Settlements:{}},proofGate=null,proofCalls=0,settlementReads=0,readsAtSend=null,sends=0,signs=0,bodyReads=0;
 const sources=Array.from({length:batch?2:1},(_,i)=>String(i+2).repeat(88)),proofs=new Map();
 sources.forEach((source,i)=>{
  const proof={mint,programId,signature:source,claimId:String(i+1).repeat(64),expectedLamports:'1000',categoryLamports:['800','80','30','20','10','30','30'],position:{settledBeforeLamports:String(i*1000),settledAfterLamports:String((i+1)*1000),policySettledLamports:String(sources.length*1000),creatorPoolBeforeLamports:String(i*800),creatorPoolAfterLamports:String((i+1)*800)}};
  proofs.set(source,proof);state.collections[source]={mint,signature:source,cluster:'devnet',scope:'per-mint-v3',status:'collected',onchainVerified:true,attribution:'mint-verified',programId,claimId:proof.claimId,router,collectedLamports:'1000'};
  state.v3Settlements[source]={mint,cluster:'devnet',status:'finalized',collectionSignature:source,settlementSignature:source,allocationPlan:v3AllocationPlan({launch,settlement:{...proof,collectionSignature:source,settlementSignature:source}})};
 });
 const args={body:async req=>{bodyReads++;return body(req);},store:{read:async()=>structuredClone(state),update:async change=>{const draft=structuredClone(state),result=await change(draft);state=JSON.parse(JSON.stringify(draft));return result;}},solanaCluster:'devnet',solanaRpcUrl:'http://unused.invalid',v3AuthorityKeypair:()=>({publicKey:authority.publicKey,remoteSign:async bytes=>{signs++;return nacl.sign.detached(bytes,authority.secretKey);}}),
  originAllowed:()=>true,referralSession:async()=>({wallet:String(wallet.publicKey),expiresAt:Date.now()+120000}),
  env:{FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_X_CLAIMS_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
  connectionFactory:()=>({getBalance:async()=>10000000,getMinimumBalanceForRentExemption:async()=>1,getLatestBlockhash:async()=>({blockhash:String(key(6).publicKey),lastValidBlockHeight:100}),isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>50}),
  verifyReadiness:async()=>{proofCalls++;if(proofGate){proofGate.entered.resolve();await proofGate.release.promise;}return{ready:true,configuredRouter:router,protectedPolicy:true};},
  rewardChainFactory:()=>({readiness:async()=>({constrainedPayouts:true}),ensureVault:async()=>rewardAddresses({programId,authority:authority.publicKey,mint}).vault}),loadSettlement:async({signature})=>{settlementReads++;return proofs.get(signature);},initializeClaimAutomation:async()=>({ready:true}),ensureAutomation:async()=>true,
  loadFunding:async input=>sends?{cluster:'devnet',mint,programId,signature:input.signature,amount:String(input.amount),recipient:String(input.recipient),category:0,balanceDeltaVerified:true}:null,
  submitTransaction:async({transaction})=>{assert(transaction.verifySignatures());const signature=bs58.encode(transaction.signature),rows=Object.values(state[x?'v3CreatorRewardFunding':'v3CreatorWalletPayout']||{});assert(rows.some(r=>r.signature===signature&&r.signedTransaction===transaction.serialize().toString('base64')),'Exact wire must be durable before transport');readsAtSend=settlementReads;sends++;return signature;},
  retryState:async()=>({retry:false}),jobWaitMs:5};
 const path=`/api/tokens/${mint}/v3-${batch?'creator-wallet-claim-batch':`creator-wallet-payout/${sources[0]}`}`;
 return{args,path,wallet,get state(){return state;},get counts(){return{proofCalls,settlementReads,readsAtSend,sends,signs,bodyReads};},gate(){return proofGate={entered:deferred(),release:deferred()};}};
}
async function httpRoute(t,f,createRoute=createV3RecipientBatchRoutes){
 const route=createRoute({...f.args,respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});
 const server=createServer((req,res)=>{void route(req,res,new URL(req.url,'http://localhost')).catch(error=>{res.writeHead(error.statusCode||500);res.end(JSON.stringify({error:error.message}));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return async(input,{raw=false,requestPath=f.path}={})=>{const res=await fetch(`http://127.0.0.1:${server.address().port}${requestPath}`,{method:'POST',headers:{'content-type':'application/json'},body:raw?input:JSON.stringify(input)});return{status:res.status,data:await res.json()};};
}
test('real HTTP detached batch retains the exact signed body after early202 and retries never submit a replacement',async t=>{
 const f=fixture({batch:true}),post=await httpRoute(t,f),prepared=await post({});assert.equal(prepared.data.status,'awaiting-wallet-signature');
 const tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);const wire=tx.serialize({requireAllSignatures:false}).toString('base64'),gate=f.gate();
 const pending=await post({walletSignedTransaction:wire});assert.equal(pending.data.status,'verifying');gate.release.resolve();
 let result;for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,5));result=await post({});if(result.data.status!=='verifying')break;}
 assert.equal(result.status,200);assert.equal(result.data.status,'finalized');assert.equal(f.counts.sends,1);const signature=result.data.signature;
 assert(Object.values(f.state.v3CreatorWalletPayout).every(row=>row.signature===signature&&row.status==='finalized'));
 await post({walletSignedTransaction:wire});assert.equal(f.counts.sends,1);
});
test('detached claims reject oversized or malformed bodies before starting proof work',async t=>{
 const f=fixture({batch:true}),post=await httpRoute(t,f);assert.equal((await post({walletSignedTransaction:'x'.repeat(4000)})).status,413);assert.equal(f.counts.proofCalls,0);
 assert.equal((await post('{',{raw:true})).status,400);assert.equal(f.counts.proofCalls,0);
});
test('a signed batch POST colliding with an unsigned poll is retained and never repeats the cold proof',async t=>{
 const f=fixture({batch:true}),post=await httpRoute(t,f),prepared=await post({}),coldReads=f.counts.settlementReads;
 const tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);const wire=tx.serialize({requireAllSignatures:false}).toString('base64'),gate=f.gate();
 await post({});const pending=await post({walletSignedTransaction:wire});assert.equal(pending.data.status,'verifying');gate.release.resolve();
 let result;for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,5));result=await post({});if(result.data.status!=='verifying')break;}
 assert.equal(result.status,200);assert.equal(f.counts.sends,1);assert.equal(f.counts.settlementReads,coldReads,'Signed approval must reuse its verified immutable scope, not repeat cold history');
});
test('X batch captures its signed body before entering detached proof work',async()=>{
 const entered=deferred(),release=deferred(),input={walletSignedTransaction:'retained-public-input'};let retained,reads=0;
 const route=createV3XClaimRoutes({solanaCluster:'devnet',env:{FUNDED_V3_X_CLAIMS_ENABLED:'true'},originAllowed:()=>true,
  xSession:async()=>({user:{id:'123'}}),referralSession:async()=>({wallet:String(key(1).publicKey),expiresAt:Date.now()+60000}),
  body:async req=>{reads++;retained=req.input;return req.input;},store:{read:async()=>{entered.resolve();await release.promise;return{};}},respond:()=>{}});
 const pending=route({method:'POST',input},{},new URL(`/api/tokens/${key(3).publicKey}/v3-x-claim-batch/execute`,'http://local'));
 try{await entered.promise;assert.equal(reads,1);assert.deepEqual(retained,input);}finally{release.resolve();await pending;}
});
// These three tests isolate actual HTTP/dispatcher/deadline wiring. The phase
// coordinator is a trusted spy; the separate shared-core/native-proof suites
// exercise genuine two-signature originals and durable receipt reconciliation.
function phasedXBoundary(f){
 const calls=[],wallet=String(f.wallet.publicKey);let n=0,prepared;
 const execute=async args=>{calls.push(args);assert.equal(args.wallet,wallet);assert(args.authorize());
  if(args.input.walletSignedTransaction){assert.equal(args.input.walletApprovalId,prepared.walletApprovalId);const tx=Transaction.from(Buffer.from(args.input.walletSignedTransaction,'base64'));assert.equal(tx.serializeMessage().toString('base64'),prepared.message);const sig=tx.signatures.find(s=>String(s.publicKey)===wallet)?.signature;assert(sig&&nacl.sign.detached.verify(tx.serializeMessage(),sig,f.wallet.publicKey.toBytes()));n++;}
  const phase=['automation','vault','funding'][n],tx=new Transaction({feePayer:f.wallet.publicKey,recentBlockhash:String(key(6).publicKey)}).add(SystemProgram.transfer({fromPubkey:key(2).publicKey,toPubkey:key(3).publicKey,lamports:1}));
  prepared={walletApprovalId:String(n+1).repeat(64),message:tx.serializeMessage().toString('base64')};
  return{status:202,data:{status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',phase,walletApprovalId:prepared.walletApprovalId,transaction:tx.serialize({requireAllSignatures:false}).toString('base64'),wallet,recipient:wallet,feePayer:wallet,accountRentPayer:String(key(2).publicKey),mint:Object.keys(f.state.launches)[0],plannedRewardLamports:String(args.sources.reduce((n,s)=>n+BigInt(s.amount),0n)),fundingVerified:false,principalPayer:'category-vault',quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',authorityAccountRentLamports:'1',authorityAccountRentItems:[{size:phase==='automation'?233:phase==='vault'?73:121,lamports:1}]}};
 };return{calls,execute};
}
test('real HTTP X approval resumes nested production funding before any second cold history pass',async t=>{
 const f=fixture({batch:true,x:true}),mint=Object.keys(f.state.launches)[0],phases=phasedXBoundary(f);
 const inner=createV3RecipientBatchRoutes({...f.args,xWalletPrefunding:phases.execute,internalX:true,referralSession:async req=>req.internalSession,respond:(res,status,data)=>{res.result={status,data};}});
 const fundXRewardsBatch=async input=>{const out={};await inner({method:'POST',internalSession:{wallet:input.wallet,expiresAt:input.expiresAt},internalInput:{xUserId:input.xUserId,sources:input.sources,walletApprovalId:input.walletApprovalId,walletSignedTransaction:input.walletSignedTransaction}},out,new URL(`/api/tokens/${mint}/v3-x-funding-batch`,'http://internal'));return out.result;};
 f.path=`/api/tokens/${mint}/v3-x-claim-batch/execute`;const post=await httpRoute(t,f,args=>createV3XClaimRoutes({...args,xSession:async()=>({user:{id:'123'}}),rewardStore:{read:async()=>({schedules:{}})},fundXRewardsBatch,verifyPolicy:async()=>({verified:false})}));
 let prepared=await post({});for(let i=0;prepared.data.status==='verifying'&&i<30;i++)prepared=await post({});
 assert.equal(prepared.data.phase,'automation');const approved=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));approved.partialSign(f.wallet);
 let result=await post({walletApprovalId:prepared.data.walletApprovalId,walletSignedTransaction:approved.serialize({requireAllSignatures:false}).toString('base64')});
 for(let i=0;result.data.status==='verifying'&&i<30;i++)result=await post({});
 assert.equal(result.status,202);assert.equal(result.data.phase,'vault');assert.notEqual(result.data.walletApprovalId,prepared.data.walletApprovalId);
 assert.equal(phases.calls.at(-1).input.walletApprovalId,prepared.data.walletApprovalId);assert.equal(f.counts.sends+f.counts.signs,0,'No historical app-paid setup/funding path may run.');
});
test('slow real HTTP X phase polling follows its signed job without replaying approval or falling back to cold preparation',async t=>{
 const f=fixture({batch:true,x:true}),mint=Object.keys(f.state.launches)[0],phases=phasedXBoundary(f),release=deferred(),requests=[];
 t.after(()=>release.resolve());
 const inner=createV3RecipientBatchRoutes({...f.args,xWalletPrefunding:async args=>{if(args.input.walletSignedTransaction)await release.promise;return phases.execute(args);},internalX:true,referralSession:async req=>req.internalSession,respond:(res,status,data)=>{res.result={status,data};}});
 const fundXRewardsBatch=async input=>{const out={};await inner({method:'POST',internalSession:{wallet:input.wallet,expiresAt:input.expiresAt},internalInput:{xUserId:input.xUserId,sources:input.sources,walletApprovalId:input.walletApprovalId,walletSignedTransaction:input.walletSignedTransaction}},out,new URL(`/api/tokens/${mint}/v3-x-funding-batch`,'http://internal'));return out.result;};
 f.path=`/api/tokens/${mint}/v3-x-claim-batch/execute`;const post=await httpRoute(t,f,args=>createV3XClaimRoutes({...args,xSession:async()=>({user:{id:'123'}}),rewardStore:{read:async()=>({schedules:{}})},fundXRewardsBatch,verifyPolicy:async()=>({verified:false})}));
 let approvals=0;
 const request=walletPaying(async(requestPath,options)=>{
  const body={...options.body};requests.push(body);const result=await post(body,{requestPath});
  if(body.walletApprovalId&&!body.walletSignedTransaction&&result.data.status==='verifying')release.resolve();
  return result.data.phase==='vault'?{data:{status:'next-phase-ready'}}:result;
 },async data=>{approvals++;const tx=Transaction.from(Buffer.from(data.transaction,'base64'));tx.partialSign(f.wallet);return{walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};});
 const result=await request(f.path,{method:'POST',body:{expectedReceivingWallet:String(f.wallet.publicKey)}});
 assert.equal(result.data.status,'next-phase-ready');assert.equal(approvals,1);
 assert.equal(requests.filter(r=>r.walletSignedTransaction).length,1);
 assert(requests.some(r=>r.walletApprovalId&&!r.walletSignedTransaction));assert.equal(f.counts.sends+f.counts.signs,0);
});

test('real HTTP single X funding keeps cold and signed polls202 through the actual internal adapter',async t=>{
 const f=fixture({x:true}),mint=Object.keys(f.state.launches)[0],phases=phasedXBoundary(f);f.path=`/api/tokens/${mint}/v3-x-claim-batch/execute`;
 const cold=f.gate();t.after(()=>cold.release.resolve());const post=await httpRoute(t,f,args=>createV3Routes({...args,xWalletPrefunding:phases.execute,xSession:async()=>({user:{id:'123'}}),rewardStore:{read:async()=>({schedules:{}})},verifyPolicy:async()=>({verified:false})}));
 assert.equal((await post({})).status,202);assert.equal((await post({})).status,202);cold.release.resolve();
 let prepared;for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,5));prepared=await post({});if(prepared.data.phase==='automation')break;assert.equal(prepared.status,202);}
 assert.equal(prepared.data.phase,'automation');const tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);
 let result=await post({walletApprovalId:prepared.data.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 for(let i=0;result.data.status==='verifying'&&i<30;i++)result=await post({});
 assert.equal(result.status,202);assert.equal(result.data.phase,'vault');assert.equal(phases.calls.at(-1).input.walletApprovalId,prepared.data.walletApprovalId);assert.equal(f.counts.sends+f.counts.signs,0);
});
test('single X funding signer released after its trusted wallet deadline cannot journal or send',async t=>{
 const f=fixture({x:true,body:async req=>req.internalInput}),source=Object.keys(f.state.collections)[0],mint=Object.keys(f.state.launches)[0],gate=f.gate();let response,phaseCalls=0;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());const expiresAt=Date.now()+50;
 const route=createV3RewardFundingRoutes({...f.args,xWalletPrefunding:async()=>{phaseCalls++;assert.fail('Expired setup must not reach the phase engine.');},claimDeadlineMs:1000,requireAuthorized:()=>true,env:{...f.args.env,FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true'},respond:(_res,status,data)=>{response={status,data};}});
 const pending=route({method:'POST',internalInput:{mint,collectionSignature:source,action:'creator-reward-funding',claimFeePayer:String(f.wallet.publicKey),claimFeePayerExpiresAt:expiresAt}}, {},new URL('/api/keeper/disburse-v3','http://internal'));
 await gate.entered.promise;t.mock.timers.tick(51);gate.release.resolve();await pending;for(let i=0;i<20;i++)await turn();
 assert.notEqual(response.data.status,'awaiting-wallet-signature');assert.equal(phaseCalls,0);assert.equal(f.counts.signs+f.counts.sends,0);assert.equal(Object.keys(f.state.v3CreatorRewardFunding||{}).length,0);
});

test('the actual X adapter carries the earlier outer actor deadline before any new wallet preparation',async t=>{
 const f=fixture({x:true}),mint=Object.keys(f.state.launches)[0],gate=f.gate();let response,blockhashReads=0;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());const ordinary=f.args.connectionFactory;
 const route=createV3Routes({...f.args,deadlineMs:40,claimDeadlineMs:1000,body:async req=>req.internalInput||{},xSession:async()=>({user:{id:'123'}}),rewardStore:{read:async()=>({schedules:{}})},
  connectionFactory:(...args)=>({...ordinary(...args),getLatestBlockhash:async()=>{blockhashReads++;return{blockhash:String(key(6).publicKey),lastValidBlockHeight:100};}}),respond:(_res,status,data)=>{response={status,data};}});
 const url=new URL(`/api/tokens/${mint}/v3-x-claim-batch/execute`,'http://local'),pending=route({method:'POST'},{},url);for(let i=0;i<15;i++)await turn();assert.equal(f.counts.proofCalls,1);
 t.mock.timers.tick(41);await pending;gate.release.resolve();for(let i=0;i<20;i++)await turn();
 for(let i=0;i<4&&response.status===202;i++){const poll=route({method:'POST'},{},url);for(let j=0;j<10;j++)await turn();t.mock.timers.tick(6);await poll;}
 assert.equal(response.status,503);assert.equal(blockhashReads,0);assert.equal(f.counts.signs+f.counts.sends,0);assert.equal(Object.keys(f.state.v3CreatorRewardFunding||{}).length,0);
});
test('public request JSON cannot invent the trusted internal X wallet expiry scope',async()=>{
 const f=fixture({x:true}),source=Object.keys(f.state.collections)[0],mint=Object.keys(f.state.launches)[0];let response;
 const route=createV3RewardFundingRoutes({...f.args,body:async req=>req.input,requireAuthorized:()=>true,env:{...f.args.env,FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true'},respond:(_res,status,data)=>{response={status,data};}});
 await route({method:'POST',input:{mint,collectionSignature:source,action:'creator-reward-funding',claimFeePayer:String(f.wallet.publicKey),claimFeePayerExpiresAt:Date.now()+86400000}}, {},new URL('/api/keeper/disburse-v3','http://local'));
 assert.equal(response.status,403);assert.equal(f.counts.proofCalls+f.counts.signs+f.counts.sends,0);
});
test('recipient batch cold proof cannot prepare a wallet message after its earlier session expiry',async t=>{
 const f=fixture({batch:true,body:async()=>({})}),gate=f.gate();let response,blockhashReads=0;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());const expiresAt=Date.now()+50,ordinary=f.args.connectionFactory;
 const route=createV3RecipientBatchRoutes({...f.args,referralSession:async()=>({wallet:String(f.wallet.publicKey),expiresAt}),
  connectionFactory:(...args)=>({...ordinary(...args),getLatestBlockhash:async()=>{blockhashReads++;return{blockhash:String(key(6).publicKey),lastValidBlockHeight:100};}}),respond:(_res,status,data)=>{response={status,data};}});
 const pending=route({method:'POST'},{},new URL(f.path,'http://local'));await gate.entered.promise;t.mock.timers.tick(51);await pending;gate.release.resolve();for(let i=0;i<20;i++)await turn();
 assert.equal(blockhashReads,0);assert.equal(f.counts.signs+f.counts.sends,0);assert.notEqual(response.data.status,'awaiting-wallet-signature');
});
test('changed retained source history rejects approval before another proof or authority signature',async t=>{
 const f=fixture({batch:true}),post=await httpRoute(t,f),prepared=await post({}),coldReads=f.counts.settlementReads;
 const approved=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));approved.partialSign(f.wallet);
 await f.args.store.update(s=>{Object.values(s.collections)[0].claimId='f'.repeat(64);});
 const result=await post({walletSignedTransaction:approved.serialize({requireAllSignatures:false}).toString('base64')});
 assert.equal(result.status,409);assert.equal(f.counts.signs,0);assert.equal(f.counts.sends,0);assert.equal(f.counts.settlementReads,coldReads);
});
test('slow valid single proof survives25.7s behind202 and polling shares one bounded proof job',async t=>{
 const f=fixture({body:async req=>req.input||{}}),gate=f.gate();let response;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());
 const route=createV3RewardFundingRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),req=()=>({method:'POST',input:{}}),url=new URL(f.path,'http://local');
 const first=route(req(),{},url);await gate.entered.promise;t.mock.timers.tick(25700);assert.equal(await first,true,'A202 response must stop route dispatch');
 assert.equal(response.status,202);assert.equal(response.data.status,'verifying');
 const poll=route(req(),{},url);for(let i=0;i<10;i++)await turn();t.mock.timers.tick(10);await poll;assert.equal(f.counts.proofCalls,1);
 gate.release.resolve();for(let i=0;i<20;i++)await turn();await route(req(),{},url);
 assert.equal(response.status,202);assert.equal(response.data.status,'awaiting-wallet-signature');assert.equal(f.counts.proofCalls,1);assert.equal(f.counts.sends,0);
 const approved=Transaction.from(Buffer.from(response.data.transaction,'base64'));approved.partialSign(f.wallet);
 const coldReads=f.counts.settlementReads;
 await route({method:'POST',input:{walletSignedTransaction:approved.serialize({requireAllSignatures:false}).toString('base64')}},{},url);
 for(let i=0;i<20;i++)await turn();await route(req(),{},url);
 assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.equal(f.counts.sends,1);const signature=response.data.signature;
 assert.equal(f.counts.settlementReads,coldReads);
 await route(req(),{},url);assert.equal(response.data.signature,signature);assert.equal(f.counts.sends,1);
});
test('a detached single proof still aborts at its bounded deadline without late writes or signatures',async t=>{
 const f=fixture({body:async()=>({})}),gate=f.gate();let response;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());
 const route=createV3RewardFundingRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),url=new URL(f.path,'http://local'),req=()=>({method:'POST'}),before=structuredClone(f.state);
 const first=route(req(),{},url);await gate.entered.promise;t.mock.timers.tick(6);await first;assert.equal(response.data.status,'verifying');
 t.mock.timers.tick(85000);gate.release.resolve();for(let i=0;i<20;i++)await turn();await route(req(),{},url);
 assert.equal(response.status,503);assert.equal(response.data.code,'V3_PROOF_TIMEOUT');assert.deepEqual(f.state,before);assert.equal(f.counts.sends,0);assert.equal(f.counts.proofCalls,1);
});

test('saved-claim recovery can verify a seven-second receipt without requesting a replacement approval',async t=>{
 const f=fixture({body:async()=>({})}),source=f.path.split('/').at(-1),settlement=f.state.v3Settlements[source];
 const amount=settlement.allocationPlan.creatorDirected.walletLamports;
 const row={cluster:'devnet',mint:settlement.mint,programId:f.state.collections[source].programId,collectionSignature:source,
  category:0,recipient:String(f.wallet.publicKey),amount,signature:'saved-original-payment',status:'verification-pending'};
 f.state.v3CreatorWalletPayout={[source]:row};const entered=deferred();let response;
 f.args.loadFunding=async()=>{entered.resolve();await new Promise(resolve=>setTimeout(resolve,7000));return{...row,balanceDeltaVerified:true};};
 f.args.verifyReadiness=()=>assert.fail('Recovery must not rerun unrelated readiness');
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const route=createV3RewardFundingRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),url=new URL(f.path,'http://local');
 const initial=route({method:'POST'},{},url);await entered.promise;t.mock.timers.tick(6);await initial;assert.equal(response.data.status,'verifying');
 t.mock.timers.tick(7000);for(let i=0;i<20;i++)await turn();await route({method:'POST'},{},url);
 assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.equal(response.data.signature,row.signature);assert.equal(f.counts.sends,0);
});

test('an expired absent original can resume its replacement approval without repeating cold history',async t=>{
 const f=fixture(),source=Object.keys(f.state.collections)[0],settled=f.state.v3Settlements[source];
 f.state.v3CreatorWalletPayout={[source]:{cluster:'devnet',mint:settled.mint,programId:f.state.collections[source].programId,
  collectionSignature:source,category:0,recipient:String(f.wallet.publicKey),amount:settled.allocationPlan.creatorDirected.walletLamports,
  signature:'expired-original',status:'verification-pending'}};
 let recoveryReads=0;f.args.retryState=async()=>{recoveryReads++;return{retry:true};};
 const post=await httpRoute(t,f,createV3RewardFundingRoutes),prepared=await post({});
 assert.equal(prepared.data.status,'awaiting-wallet-signature');const coldReads=f.counts.settlementReads;
 const tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);
 let result=await post({walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 for(let i=0;result.data.status==='verifying'&&i<20;i++)result=await post({});
 assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.status,'finalized');
 assert.equal(f.counts.sends,1);assert.equal(f.counts.signs,1);assert.equal(f.counts.settlementReads,coldReads);
 assert.equal(recoveryReads,2,'The original must be proven absent again immediately before replacing it.');
});

for(const change of ['payment','source'])test(`expired original recovery rejects a changed ${change} during wallet approval`,async t=>{
 const f=fixture(),source=Object.keys(f.state.collections)[0],settled=f.state.v3Settlements[source];
 f.state.v3CreatorWalletPayout={[source]:{cluster:'devnet',mint:settled.mint,programId:f.state.collections[source].programId,
  collectionSignature:source,category:0,recipient:String(f.wallet.publicKey),amount:settled.allocationPlan.creatorDirected.walletLamports,
  signature:'expired-original',status:'verification-pending'}};
 f.args.retryState=async()=>({retry:true});
 const post=await httpRoute(t,f,createV3RewardFundingRoutes),prepared=await post({});
 assert.equal(prepared.data.status,'awaiting-wallet-signature');
 const tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);
 await f.args.store.update(state=>{if(change==='payment')state.v3CreatorWalletPayout[source].signature='concurrent-original';
  else state.collections[source].claimId='f'.repeat(64);});
 const result=await post({walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 assert.equal(result.status,409);assert.equal(f.counts.signs,0);assert.equal(f.counts.sends,0);
});

function expiredBatch(f){
 const sources=Object.keys(f.state.collections).sort(),mint=f.state.collections[sources[0]].mint;
 const batch={withdrawalId:'a'.repeat(64),sources:sources.map(source=>({source,amount:f.state.v3Settlements[source].allocationPlan.creatorDirected.walletLamports}))};
 batch.totalAmount=String(batch.sources.reduce((sum,row)=>sum+BigInt(row.amount),0n));
 f.state.v3CreatorWalletPayout=Object.fromEntries(batch.sources.map(({source,amount})=>[source,{cluster:'devnet',mint,
  programId:f.state.collections[source].programId,collectionSignature:source,category:0,recipient:String(f.wallet.publicKey),amount,
  batch,signature:'expired-batch-original',status:'verification-pending'}]));
 f.args.retryState=async()=>({retry:true});return batch;
}

test('expired combined original resumes after fresh absence proof without repeating cold history',async t=>{
 const f=fixture({batch:true});expiredBatch(f);let recoveryReads=0;f.args.retryState=async()=>{recoveryReads++;return{retry:true};};
 const post=await httpRoute(t,f),prepared=await post({});assert.equal(prepared.data.status,'awaiting-wallet-signature');
 const coldReads=f.counts.settlementReads,tx=Transaction.from(Buffer.from(prepared.data.transaction,'base64'));tx.partialSign(f.wallet);
 let result=await post({walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 for(let i=0;result.data.status==='verifying'&&i<20;i++)result=await post({});
 assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(f.counts.sends,1);assert.equal(f.counts.signs,1);
 assert.equal(f.counts.settlementReads,coldReads);assert.equal(recoveryReads,2);
});

test('expired combined original cannot reset its actor deadline while resuming a wallet approval',async t=>{
 const f=fixture({batch:true,body:async req=>req.input||{}});expiredBatch(f);let response;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});f.args.deadlineMs=50;
 const route=createV3RecipientBatchRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),url=new URL(f.path,'http://local');
 await route({method:'POST',input:{}},{},url);assert.equal(response.data.status,'awaiting-wallet-signature');
 const tx=Transaction.from(Buffer.from(response.data.transaction,'base64'));tx.partialSign(f.wallet);
 const gate=f.gate();t.after(()=>gate.release.resolve());t.mock.timers.tick(49);
 const signed=route({method:'POST',input:{walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}},{},url);
 await gate.entered.promise;t.mock.timers.tick(20);gate.release.resolve();for(let i=0;i<30;i++)await turn();await signed;
 assert.equal(f.counts.signs,0);assert.equal(f.counts.sends,0);
 assert(Object.values(f.state.v3CreatorWalletPayout).every(row=>row.signature==='expired-batch-original'));
});

test('slow preparation preserves bounded time for wallet review and fresh original-payment checks',async t=>{
 const f=fixture({body:async req=>req.input||{}}),source=Object.keys(f.state.collections)[0],settled=f.state.v3Settlements[source];
 f.state.v3CreatorWalletPayout={[source]:{cluster:'devnet',mint:settled.mint,programId:f.state.collections[source].programId,
  collectionSignature:source,category:0,recipient:String(f.wallet.publicKey),amount:settled.allocationPlan.creatorDirected.walletLamports,
  signature:'expired-original',status:'verification-pending'}};
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 f.args.referralSession=async()=>({wallet:String(f.wallet.publicKey),expiresAt:301000});
 const entered=[deferred(),deferred()];let recoveries=0,response;
 f.args.retryState=async()=>{entered[recoveries++].resolve();await new Promise(resolve=>setTimeout(resolve,20000));return{retry:true};};
 const gate=f.gate();t.after(()=>gate.release.resolve());
 const route=createV3RewardFundingRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),url=new URL(f.path,'http://local');
 const initial=route({method:'POST',input:{}},{},url);await entered[0].promise;t.mock.timers.tick(20000);await initial;
 await gate.entered.promise;t.mock.timers.tick(75000);gate.release.resolve();for(let i=0;i<30;i++)await turn();
 await route({method:'POST',input:{}},{},url);assert.equal(response.data.status,'awaiting-wallet-signature');
 const coldReads=f.counts.settlementReads,tx=Transaction.from(Buffer.from(response.data.transaction,'base64'));tx.partialSign(f.wallet);
 t.mock.timers.tick(20000);const signed=route({method:'POST',input:{walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')}},{},url);
 await entered[1].promise;t.mock.timers.tick(20000);for(let i=0;i<30;i++)await turn();await signed;
 await route({method:'POST',input:{}},{},url);
 assert.equal(response.status,200,JSON.stringify(response.data));assert.equal(f.counts.sends,1);assert.equal(f.counts.settlementReads,coldReads);
});
