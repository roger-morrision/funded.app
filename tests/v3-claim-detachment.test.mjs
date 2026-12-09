import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {setImmediate as turn} from 'node:timers/promises';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {readJsonBody} from '../server/request-body.mjs';
import {createV3RecipientBatchRoutes} from '../server/routes/v3-recipient-batch-claims.mjs';
import {createV3RewardFundingRoutes} from '../server/routes/v3-reward-funding.mjs';
import {createV3XClaimRoutes} from '../server/routes/v3-x-claims.mjs';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';

const key=n=>Keypair.fromSeed(Buffer.alloc(32,n));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
function fixture({batch=false,body=req=>readJsonBody(req,{timeoutMs:30,maxBytes:3000})}={}){
 const wallet=key(1),authority=key(2),mint=String(key(3).publicKey),programId=String(key(4).publicKey),router=String(key(5).publicKey);
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:String(wallet.publicKey),pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(authority.publicKey)},feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0}}}};
 let state={launches:{[mint]:launch},collections:{},v3Settlements:{}},proofGate=null,proofCalls=0,sends=0,bodyReads=0;
 const sources=Array.from({length:batch?2:1},(_,i)=>String(i+2).repeat(88)),proofs=new Map();
 sources.forEach((source,i)=>{
  const proof={mint,programId,signature:source,claimId:String(i+1).repeat(64),expectedLamports:'1000',categoryLamports:['800','80','30','20','10','30','30'],position:{settledBeforeLamports:String(i*1000),settledAfterLamports:String((i+1)*1000),policySettledLamports:String(sources.length*1000),creatorPoolBeforeLamports:String(i*800),creatorPoolAfterLamports:String((i+1)*800)}};
  proofs.set(source,proof);state.collections[source]={mint,signature:source,cluster:'devnet',scope:'per-mint-v3',status:'collected',onchainVerified:true,attribution:'mint-verified',programId,claimId:proof.claimId,router,collectedLamports:'1000'};
  state.v3Settlements[source]={mint,cluster:'devnet',status:'finalized',collectionSignature:source,settlementSignature:source,allocationPlan:v3AllocationPlan({launch,settlement:{...proof,collectionSignature:source,settlementSignature:source}})};
 });
 const args={body:async req=>{bodyReads++;return body(req);},store:{read:async()=>structuredClone(state),update:async change=>{const draft=structuredClone(state),result=await change(draft);state=JSON.parse(JSON.stringify(draft));return result;}},solanaCluster:'devnet',solanaRpcUrl:'http://unused.invalid',v3AuthorityKeypair:()=>authority,
  originAllowed:()=>true,referralSession:async()=>({wallet:String(wallet.publicKey),expiresAt:Date.now()+120000}),
  env:{FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
  connectionFactory:()=>({getBalance:async()=>10000000,getMinimumBalanceForRentExemption:async()=>1,getLatestBlockhash:async()=>({blockhash:String(key(6).publicKey),lastValidBlockHeight:100}),isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>50}),
  verifyReadiness:async()=>{proofCalls++;if(proofGate){proofGate.entered.resolve();await proofGate.release.promise;}return{ready:true,configuredRouter:router,protectedPolicy:true};},
  rewardChainFactory:()=>({readiness:async()=>({constrainedPayouts:true})}),loadSettlement:async({signature})=>proofs.get(signature),initializeClaimAutomation:async()=>({ready:true}),
  loadFunding:async input=>sends?{cluster:'devnet',mint,programId,signature:input.signature,amount:String(input.amount),recipient:String(wallet.publicKey),category:0,balanceDeltaVerified:true}:null,
  submitTransaction:async({transaction})=>{assert(transaction.verifySignatures());const signature=bs58.encode(transaction.signature),rows=Object.values(state.v3CreatorWalletPayout||{});assert(rows.some(r=>r.signature===signature&&r.signedTransaction===transaction.serialize().toString('base64')),'Exact wire must be durable before transport');sends++;return signature;},
  retryState:async()=>({retry:false}),jobWaitMs:5};
 const path=`/api/tokens/${mint}/v3-${batch?'creator-wallet-claim-batch':`creator-wallet-payout/${sources[0]}`}`;
 return{args,path,wallet,get state(){return state;},get counts(){return{proofCalls,sends,bodyReads};},gate(){return proofGate={entered:deferred(),release:deferred()};}};
}
async function httpRoute(t,f){
 const route=createV3RecipientBatchRoutes({...f.args,respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});
 const server=createServer((req,res)=>{void route(req,res,new URL(req.url,'http://localhost')).catch(error=>{res.writeHead(error.statusCode||500);res.end(JSON.stringify({error:error.message}));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return async(input,{raw=false}={})=>{const res=await fetch(`http://127.0.0.1:${server.address().port}${f.path}`,{method:'POST',headers:{'content-type':'application/json'},body:raw?input:JSON.stringify(input)});return{status:res.status,data:await res.json()};};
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
test('X batch captures its signed body before entering detached proof work',async()=>{
 const entered=deferred(),release=deferred(),input={walletSignedTransaction:'retained-public-input'};let retained,reads=0;
 const route=createV3XClaimRoutes({solanaCluster:'devnet',env:{FUNDED_V3_X_CLAIMS_ENABLED:'true'},originAllowed:()=>true,
  xSession:async()=>({user:{id:'123'}}),referralSession:async()=>({wallet:String(key(1).publicKey),expiresAt:Date.now()+60000}),
  body:async req=>{reads++;retained=req.input;return req.input;},store:{read:async()=>{entered.resolve();await release.promise;return{};}},respond:()=>{}});
 const pending=route({method:'POST',input},{},new URL(`/api/tokens/${key(3).publicKey}/v3-x-claim-batch/execute`,'http://local'));
 try{await entered.promise;assert.equal(reads,1);assert.deepEqual(retained,input);}finally{release.resolve();await pending;}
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
 await route({method:'POST',input:{walletSignedTransaction:approved.serialize({requireAllSignatures:false}).toString('base64')}},{},url);
 assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.equal(f.counts.sends,1);const signature=response.data.signature;
 await route(req(),{},url);assert.equal(response.data.signature,signature);assert.equal(f.counts.sends,1);
});
test('a detached single proof still aborts at its bounded deadline without late writes or signatures',async t=>{
 const f=fixture({body:async()=>({})}),gate=f.gate();let response;
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});t.after(()=>gate.release.resolve());
 const route=createV3RewardFundingRoutes({...f.args,respond:(_res,status,data)=>{response={status,data};}}),url=new URL(f.path,'http://local'),req=()=>({method:'POST'}),before=structuredClone(f.state);
 const first=route(req(),{},url);await gate.entered.promise;t.mock.timers.tick(15001);await first;assert.equal(response.data.status,'verifying');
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
