import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {collectAndSettleReferral} from '../scripts/devnet-e2e/flows/referral-lifecycle.mjs';
const controls=await import('../scripts/devnet-e2e/buyback-source-controls.mjs').catch(()=>({}));
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58(),source='3cmdgKnkNTXaA8AuLD7SsqzBSF2mrRCZdnKziYw1YLu2UbeJPoj6fHgbKjCFfW9p5RerswSczJmRae8rXYLmu2nu';
function fixture(){
 let now=Date.now();const expected={build:'a'.repeat(40),mint:'Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',funder:key(1),authority:key(2),keeper:key(3),appId:'b'.repeat(64),workerId:'c'.repeat(64)};
 const iso=()=>new Date(now).toISOString(),stages=['fresh-collection-cost-guard','fresh-settlement-cost-guard','fresh-balance-liability-guard'];
 const cost=()=>({...expected,readOnly:true,costOnly:true,checkedAt:iso(),stages:stages.map(stage=>({stage,startedAt:iso(),checkedAt:iso()})),
  collection:{keeper:expected.keeper,capSatisfied:true,feeLamports:'5000',payerDebitLamports:'5000'},settlement:{authority:expected.authority,capSatisfied:true,authorityMaximumLamports:'4000000'},
  audit:{...expected,checkedAt:iso(),liabilitiesMeasured:true,liabilitiesClear:true,authorityPendingLamports:'0',authorityBalanceLamports:'4000000000',funderBalanceLamports:'120000000'},transactionsSigned:0,transactionsSubmitted:0,ledgerWrites:0});
 const lease={...expected,deadlineAt:new Date(now+285000).toISOString(),caps:{buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285}};
 const proof=()=>({...expected,checked:true,paused:true,appPaused:false,watchdogActive:true,deadlineAt:lease.deadlineAt,startedAt:iso(),checkedAt:iso()});
 return{expected,cost,lease,proof,now:()=>now,advance:ms=>{now+=ms;}};
}
test('cost admission binds reviewed mint and exact public roles and refuses stale individual guard stages',()=>{
 assert.equal(typeof controls.requireCurrentCostGuard,'function');const f=fixture();assert.equal(controls.requireCurrentCostGuard(f.cost(),f.expected,{now:f.now}).build,f.expected.build);
 for(const change of [r=>r.mint=key(7),r=>r.funder=key(7),r=>r.authority=key(7),r=>r.keeper=key(7),r=>r.collection.keeper=key(7),
  r=>r.settlement.authority=key(7),r=>r.audit.funder=key(7),r=>r.stages[0].startedAt=new Date(f.now()-31000).toISOString(),r=>delete r.stages[1].checkedAt]){
  const row=f.cost();change(row);assert.throws(()=>controls.requireCurrentCostGuard(row,f.expected,{now:f.now}));
 }
});
test('actual collection/settlement helper refreshes cost and exact lease evidence immediately before both POSTs',async()=>{
 assert.equal(typeof controls.installBuybackSourcePostGuards,'function');const f=fixture(),events=[];
 const ctx={env:{},chain:{connection:{getSignatureStatus:async()=>({value:{err:null,confirmationStatus:'finalized'}}),getTransaction:async()=>({slot:10,meta:{err:null}})}},
  api:{post:async path=>{events.push('POST '+path);return path.endsWith('/collect')?{status:200,data:{mint:f.expected.mint,signature:source,status:'collected',onchainVerified:true,collectedLamports:10000}}:
   {status:200,data:{mint:f.expected.mint,collectionSignature:source,status:'finalized',settlementSignature:'4'.repeat(88)}};}}};
 controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,refreshCost:async({operation})=>{events.push('cost '+operation);return f.cost();},
  verifyLease:async()=>{events.push('lease');return f.proof();},journal:async()=>{events.push('journal');},now:f.now});
 const result=await collectAndSettleReferral(ctx,f.expected.mint);assert.equal(result.collectionSignature,source);
 assert.deepEqual(events,['cost collect','lease','journal','POST /api/keeper/collect','journal','cost settle','lease','journal','POST /api/keeper/settle-v3','journal']);
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);
});
test('stale refreshed cost or changed/expired lease blocks source POST after every awaited check',async()=>{
 assert.equal(typeof controls.installBuybackSourcePostGuards,'function');
 for(const invalid of ['stage','identity','lease-expired-after-journal','cost-expired-after-journal']){
  const f=fixture();let posts=0;const ctx={api:{post:async()=>{posts++;}}};
  controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,now:f.now,
   refreshCost:async()=>{const row=f.cost();if(invalid==='stage')row.stages[0].checkedAt=new Date(f.now()-31000).toISOString();return row;},
   verifyLease:async()=>{const row=f.proof();if(invalid==='identity')row.workerId='d'.repeat(64);return row;},
   journal:async()=>{if(invalid==='lease-expired-after-journal')f.advance(280000);if(invalid==='cost-expired-after-journal')f.advance(31000);}});
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));assert.equal(posts,0);
 }
});
test('final buy signing admission rechecks quote and lease after delayed verification awaits',async()=>{
 assert.equal(typeof controls.createBuybackSourceSigningGuard,'function');
 for(const invalid of ['quote','lease']){
  const f=fixture(),quoteExpiresAt=new Date(f.now()+60000).toISOString();
  const guard=controls.createBuybackSourceSigningGuard({expected:f.expected,getLease:()=>f.lease,now:f.now,verifyLease:async()=>{const row=f.proof();f.advance(invalid==='quote'?50000:280000);return row;}});
  await assert.rejects(guard({mint:f.expected.mint,payer:f.expected.funder,quoteExpiresAt}));
 }
});


const {createKeeperCollectionRoutes}=await import('../server/routes/keeper-collection.mjs');
function routeProducer(f,{status='review-required',result,prior}={}){
 const mint=f.expected.mint,state={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creator:key(9),pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:key(8),router:key(9)}}},
  collections:prior?{[prior.signature]:structuredClone(prior)}:{},v3Settlements:{},alerts:status?{[`fee-collect:${mint}`]:{mint,status,signature:prior?.signature}}:{}};
 let submissions=0;const handler=createKeeperCollectionRoutes({solanaCluster:'devnet',env:{},requireAuthorized:()=>true,body:async req=>req.input,
  store:{read:async()=>state,readLaunch:async()=>state.launches[mint],update:async change=>change(state)},
  collectPumpCreatorFees:async({onSigned})=>{submissions++;
   if(result?.signature)await onSigned({mint,scope:'per-mint-v3',signature:result.signature,status:'verification-pending',lastValidBlockHeight:100});
   return result||{scope:'per-mint-v3',mint,status:'nothing-to-collect'};},respond:(res,status,data)=>Object.assign(res,{status,data})});
 return{state,get submissions(){return submissions;},get:async path=>{const response={};await handler({method:'GET'},response,new URL('http://offline'+path));return response;},post:async(path,input)=>{const response={};await handler({method:'POST',input},response,new URL('http://offline'+path));return response;}};
}
function protectedProducer(f,post,journal){
 const ctx={api:{post}};const guard=controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,refreshCost:async()=>f.cost(),verifyLease:async()=>f.proof(),journal,now:f.now});return{ctx,guard};
}
test('real keeper 409 lock response is summarized before missing-identity stop',async()=>{
 const f=fixture(),producer=routeProducer(f),rows=[];const {ctx}=protectedProducer(f,producer.post,async r=>rows.push(r));
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));
 const response=rows.find(r=>r.event==='fresh-source-operation-response');assert.ok(response,'HTTP response must survive a stop');
 assert.equal(response.httpStatus,409);assert.equal(response.response.errorCode,'collection-reconciliation-required');assert.equal(response.collectionSignature,null);assert.equal(producer.submissions,0);
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);
});
test('real keeper empty success and no-fees preserve statuses without replacement POST',async()=>{
 for(const status of ['nothing-to-collect','no-fees']){
  const f=fixture(),producer=routeProducer(f,{status:null,result:{scope:'per-mint-v3',mint:f.expected.mint,status}}),rows=[];const {ctx}=protectedProducer(f,producer.post,async r=>rows.push(r));
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));const response=rows.find(r=>r.event==='fresh-source-operation-response');assert.ok(response,'Empty success must survive a stop');
  assert.equal(response.httpStatus,200);assert.equal(response.status,status);assert.equal(response.response.kind,'empty-collection');
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);assert.equal(producer.submissions,1);
 }
});
test('response evidence drops untrusted fields and rejects nested or error-status signatures',async()=>{
 const marker='SECRET_SENTINEL_private_auth_key_transaction';
 for(const response of [{status:200,data:{status:marker,error:marker,signature:marker,signedTransaction:marker,token:marker,nested:{signature:source}}},
  {status:503,data:{status:'verification-pending',signature:source,error:marker}},{status:200,data:null}]){
  const f=fixture(),rows=[];let posts=0;const {ctx,guard}=protectedProducer(f,async()=>{posts++;return response;},async r=>rows.push(r));
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));const saved=rows.find(r=>r.event==='fresh-source-operation-response');assert.ok(saved);
  assert(!JSON.stringify(saved).includes(marker));assert(JSON.stringify(saved).length<1800);assert.equal(guard.collectionSignature,null);
  await assert.rejects(ctx.api.post('/api/keeper/settle-v3',{mint:f.expected.mint,collectionSignature:source}));assert.equal(posts,1);
 }
});
test('transport failures retain unknown-outcome marker without exception text or retry',async()=>{
 const f=fixture(),rows=[],error=Error('SECRET_SENTINEL_AUTHORIZATION');let posts=0;const {ctx}=protectedProducer(f,async()=>{posts++;throw error;},async r=>rows.push(r));
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),e=>e===error);const saved=rows.find(r=>r.event==='fresh-source-operation-response');assert.ok(saved);
 assert.equal(saved.response.kind,'transport-failure');assert.equal(saved.httpStatus,null);assert(!JSON.stringify(saved).includes('SECRET_SENTINEL'));
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);assert.equal(posts,1);
});
test('response journal failure prevents settlement even when original collection returned identity',async()=>{
 const f=fixture();let posts=0;const {ctx,guard}=protectedProducer(f,async()=>{posts++;return{status:200,data:{mint:f.expected.mint,status:'collected',signature:source,onchainVerified:true,collectedLamports:10000}};},
  async row=>{if(row.event==='fresh-source-operation-response')throw Error('offline disk failure');});
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/offline disk failure/);assert.equal(guard.collectionSignature,null);
 await assert.rejects(ctx.api.post('/api/keeper/settle-v3',{mint:f.expected.mint,collectionSignature:source}));assert.equal(posts,1);
});
test('real keeper old-original conflict is retained but never admitted as fresh or rewritten',async()=>{
 const f=fixture(),prior={mint:f.expected.mint,signature:source,scope:'per-mint-v3',cluster:'devnet',status:'verification-pending',signedTransaction:'SYNTHETIC_KEEP_BYTES',recordedAt:'2026-01-01T00:00:00.000Z'};
 const producer=routeProducer(f,{status:null,prior}),before=JSON.stringify(producer.state),rows=[];const {ctx,guard}=protectedProducer(f,producer.post,async r=>rows.push(r));
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));const saved=rows.find(r=>r.event==='fresh-source-operation-response');assert.ok(saved);
 assert.equal(saved.httpStatus,409);assert.equal(saved.response.collectionSignature,source);assert.equal(guard.collectionSignature,null);assert.equal(JSON.stringify(producer.state),before);assert.equal(producer.submissions,0);
});

test('sanitized journal excludes credentialed URLs, Bearer values, control characters and nested key/transaction fields',async()=>{
 const f=fixture(),marker='SECRET_SENTINEL',unsafe=`https://private-user:${marker}@invalid.example/path?token=${marker}&key=${marker}\r\nAuthorization: Bearer ${marker}\u0000`;
 for(const data of [{status:unsafe,error:unsafe,mint:unsafe,signature:unsafe,collectionSignature:unsafe,settlementSignature:unsafe,
  nested:{auth:unsafe,token:unsafe,privateKey:unsafe,secretKey:unsafe,rawTransaction:unsafe,signedTransaction:unsafe}},
  {status:'verification-pending',mint:f.expected.mint,error:{message:unsafe,privateKey:unsafe},transactionBase64:unsafe}]){
  const rows=[];const {ctx}=protectedProducer(f,async()=>({status:503,data}),async r=>rows.push(r));await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));
  const saved=JSON.stringify(rows.find(r=>r.event==='fresh-source-operation-response'));
  for(const prohibited of [marker,'private-user','invalid.example','Bearer','privateKey','secretKey','rawTransaction','signedTransaction','transactionBase64','Authorization','\\r','\\n','\\u0000'])assert(!saved.includes(prohibited),prohibited);
  assert(saved.length<1800);
 }
});
test('real producer 200 positive collection and pending original contracts activate identity after evidence persistence',async()=>{
 for(const status of ['collected','verification-pending']){
  const f=fixture(),rows=[],producer=routeProducer(f,{status:null,result:{scope:'per-mint-v3',mint:f.expected.mint,signature:source,status,
   onchainVerified:status==='collected',collectedLamports:status==='collected'?10000:null}});
  const {ctx,guard}=protectedProducer(f,producer.post,async r=>rows.push(r));const response=await ctx.api.post('/api/keeper/collect',{mint:f.expected.mint});
  assert.equal(response.status,200);assert.equal(guard.collectionSignature,source);assert.equal(rows.at(-1).collectionSignature,source);
  assert.equal(rows.at(-1).response.signature,source);assert.equal(producer.submissions,1);
 }
});
test('collection success with mismatched mint or incomplete finalized proof cannot unlock settlement',async()=>{
 for(const fields of [{mint:key(7)},{onchainVerified:false},{collectedLamports:0},{status:'nothing-to-collect'},{error:'unexpected'}]){
  const f=fixture(),rows=[];let posts=0;const {ctx,guard}=protectedProducer(f,async()=>{posts++;return{status:200,data:{mint:f.expected.mint,signature:source,status:'collected',onchainVerified:true,collectedLamports:10000,...fields}};},async r=>rows.push(r));
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));assert.equal(guard.collectionSignature,null);assert.ok(rows.find(r=>r.event==='fresh-source-operation-response'));assert.equal(posts,1);
 }
});

test('honest background original appearing after ready read is retained as conflict and never substituted or replayed',async()=>{
 const enabled=process.env.FUNDED_V3_COLLECTION_ENABLED;process.env.FUNDED_V3_COLLECTION_ENABLED='true';
 try{
  const {requireFreshCollectionReadiness}=await import('../scripts/devnet-e2e/fresh-native-trade.mjs');
  const f=fixture(),producer=routeProducer(f,{status:null}),rows=[];const {ctx,guard}=protectedProducer(f,producer.post,async r=>rows.push(r));ctx.api.get=producer.get;
  await requireFreshCollectionReadiness(ctx,f.expected.mint);
  const original={mint:f.expected.mint,signature:source,scope:'per-mint-v3',cluster:'devnet',status:'verification-pending',signedTransaction:'SYNTHETIC_BACKGROUND_ORIGINAL',recordedAt:'2026-01-01T00:00:00.000Z'};
  producer.state.collections[source]=original;const before=JSON.stringify(producer.state);
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));
  assert.equal(rows.at(-1).httpStatus,409);assert.equal(rows.at(-1).response.collectionSignature,source);assert.equal(guard.collectionSignature,null);
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);
  await assert.rejects(ctx.api.post('/api/keeper/settle-v3',{mint:f.expected.mint,collectionSignature:source}));
  assert.equal(JSON.stringify(producer.state),before);assert.equal(producer.submissions,0);
 }finally{if(enabled===undefined)delete process.env.FUNDED_V3_COLLECTION_ENABLED;else process.env.FUNDED_V3_COLLECTION_ENABLED=enabled;}
});

test('malformed collection amounts cannot throw before sanitized response persistence',async()=>{
 for(const collectedLamports of [{toString:'SECRET_SENTINEL'},[],9007199254740992,'9007199254740992']){
  const f=fixture(),rows=[];const {ctx,guard}=protectedProducer(f,async()=>({status:200,data:{mint:f.expected.mint,status:'collected',onchainVerified:true,signature:source,collectedLamports}}),async r=>rows.push(r));
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));assert.ok(rows.find(r=>r.event==='fresh-source-operation-response'));
  assert.equal(guard.collectionSignature,null);assert(!JSON.stringify(rows.at(-1)).includes('SECRET_SENTINEL'));
 }
});

test('fresh collection rejects conflicting or malformed signature aliases before admitting settlement',async()=>{
 for(const alias of ['4'.repeat(88),null,' ',{},1]){
  const f=fixture(),rows=[];let posts=0;const {ctx,guard}=protectedProducer(f,async()=>{posts++;return{status:200,data:{mint:f.expected.mint,status:'verification-pending',signature:source,collectionSignature:alias}};},async r=>rows.push(r));
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));assert.equal(guard.collectionSignature,null);
  assert.ok(rows.find(r=>r.event==='fresh-source-operation-response'));await assert.rejects(ctx.api.post('/api/keeper/settle-v3',{mint:f.expected.mint,collectionSignature:source}));assert.equal(posts,1);
 }
 const f=fixture(),{ctx,guard}=protectedProducer(f,async()=>({status:200,data:{mint:f.expected.mint,status:'verification-pending',signature:source,collectionSignature:source}}),async()=>{});
 await ctx.api.post('/api/keeper/collect',{mint:f.expected.mint});assert.equal(guard.collectionSignature,source);
});


const {PROGRAM_ID,PROGRAM_DATA_SHA256,DEVNET_GENESIS_HASH}=await import('../scripts/devnet-e2e/config.mjs');
const {deriveMintRouterV3}=await import('../mint-router-v3.js');
function reconcileFixture({transient=0,transportFailures=0,finality='valid',responseChange=()=>{},sourceChange=()=>{},journalChange=()=>{}}={}){
 const f=fixture(),mint=f.expected.mint,router=deriveMintRouterV3(PROGRAM_ID,mint).address.toBase58(),rows=[],posts=[];
 const pending={mint,signature:source,router,programId:PROGRAM_ID,scope:'per-mint-v3',cluster:'devnet',status:'verification-pending',
  attribution:'unverified',onchainVerified:false,lastValidBlockHeight:100,blockhash:key(9),signedTransaction:'SYNTHETIC_KEEP_ORIGINAL_BYTES'};sourceChange(pending);
 const state={launches:{[mint]:{mint,creator:router,creatorWallet:key(6),cluster:'devnet',onchainVerified:true,
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,router,programId:PROGRAM_ID,initialAuthority:f.expected.authority,protocolSplit:{}}}},collections:{},alerts:{},v3Settlements:{}};
 const connection={getSignatureStatus:async signature=>{assert.equal(signature,source);return{value:{err:null,confirmationStatus:finality==='pending'?'confirmed':'finalized'}};},
  getTransaction:async signature=>{assert.equal(signature,source);return{slot:10,meta:{err:finality==='failed'?{failed:true}:null},
   transaction:{signatures:[finality==='wrong-signature'?'4'.repeat(88):source],message:{accountKeys:[f.expected.keeper]}}};}};
 const handler=createKeeperCollectionRoutes({solanaCluster:'devnet',env:{FUNDED_V3_FEE_ROUTER_PROGRAM_ID:PROGRAM_ID,FUNDED_V3_PROGRAM_DATA_SHA256:PROGRAM_DATA_SHA256},
  requireAuthorized:()=>true,body:async req=>req.input,store:{read:async()=>state,readLaunch:async()=>state.launches[mint],update:async change=>change(state)},
  collectPumpCreatorFees:async({onSigned})=>{await onSigned(pending);return pending;},connectionFactory:()=>connection,
  verifyV3LaunchRouterReadiness:async()=>({ready:true,configuredRouter:router}),
  loadFinalizedV3PumpCollection:async({signature})=>({mint,signature,router,expectedLamports:10000n,claimId:Buffer.alloc(32,7),slot:signature===source?10:9}),
  respond:(res,status,data)=>Object.assign(res,{status,data})});
 const ctx={dryRun:false,genesis:DEVNET_GENESIS_HASH,config:{programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,appOrigin:'http://offline'},
  env:{FUNDED_E2E_POLL_TIMEOUT_MS:'100',FUNDED_E2E_POLL_INTERVAL_MS:'1'},now:f.now,sleep:async ms=>f.advance(ms),chain:{connection},api:{post:async(path,input,options)=>{
   posts.push({path,input:structuredClone(input),options});
   if(path==='/api/keeper/reconcile-v3-collection'){
    if(transportFailures-->0)throw Error('fetch failed SECRET_SENTINEL_AUTH');
    if(transient-->0)return{status:503,data:{error:'SECRET_SENTINEL_AUTH'}};
   }
   if(path==='/api/keeper/settle-v3')return{status:200,data:{mint,collectionSignature:source,status:'finalized',settlementSignature:'4'.repeat(88)}};
   const response={};await handler({method:'POST',input},response,new URL('http://offline'+path));
   if(path==='/api/keeper/reconcile-v3-collection')responseChange(response);return response;
  }}};
 const guard=controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,refreshCost:async()=>f.cost(),verifyLease:async()=>f.proof(),
  journal:async row=>{journalChange(row);rows.push(structuredClone(row));},now:f.now});
 return{f,ctx,guard,rows,posts,state,router};
}
test('new pending original reconciles through actual helper and producer with bounded same-original transient rereads',async()=>{
 const r=reconcileFixture({transient:1});const result=await collectAndSettleReferral(r.ctx,r.f.expected.mint);
 assert.equal(result.collectionSignature,source);assert.equal(result.pending,false);
 assert.deepEqual(r.posts.map(row=>row.path),['/api/keeper/collect','/api/keeper/reconcile-v3-collection','/api/keeper/reconcile-v3-collection','/api/keeper/settle-v3']);
 const requests=r.rows.filter(row=>row.event==='fresh-source-reconciliation-request'),outcomes=r.rows.filter(row=>row.event==='fresh-source-reconciliation-response');
 assert.equal(requests.length,2);assert.equal(outcomes.length,2);assert.deepEqual(outcomes.map(row=>row.httpStatus),[503,200]);
 assert(requests.every(row=>row.collectionSignature===source&&row.financialSigning===false));
 assert.equal(r.state.collections[source].signedTransaction,'SYNTHETIC_KEEP_ORIGINAL_BYTES');assert.equal(r.state.collections[source].status,'collected');
 assert(!JSON.stringify(r.rows).includes('SECRET_SENTINEL'));assert(!JSON.stringify(r.rows).includes('SYNTHETIC_KEEP_ORIGINAL_BYTES'));
 assert(r.posts.filter(row=>row.path.includes('reconcile')).every(row=>row.options.auth===true&&row.options.timeout>0&&row.options.timeout<=120000));
});
test('reconciliation refuses unknown old or mismatched identity before forwarding and journals sanitized request first',async()=>{
 const unknown=reconcileFixture();await assert.rejects(unknown.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:unknown.f.expected.mint,signature:source},{auth:true,timeout:120000}));
 assert.equal(unknown.posts.length,0);assert.equal(unknown.rows.at(-1).event,'fresh-source-reconciliation-request');
 for(const mutate of [r=>({mint:key(7),signature:source}),r=>({mint:r.f.expected.mint,signature:'4'.repeat(88)}),
  r=>({mint:r.f.expected.mint,signature:source,collectionSignature:'4'.repeat(88)}),r=>{r.ctx.config.programId=key(7);return{mint:r.f.expected.mint,signature:source};},
  r=>{r.ctx.config.programDataSha256='b'.repeat(64);return{mint:r.f.expected.mint,signature:source};},
  r=>{r.ctx.chain={connection:r.ctx.chain.connection};return{mint:r.f.expected.mint,signature:source};},
  r=>{r.f.lease.deadlineAt=new Date(Date.parse(r.f.lease.deadlineAt)+30000).toISOString();return{mint:r.f.expected.mint,signature:source};}]){
  const r=reconcileFixture();await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});const before=JSON.stringify(r.state.collections[source]),input=mutate(r);
  await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',input,{auth:true,timeout:120000}));
  assert.equal(r.posts.length,1);assert.equal(r.rows.at(-1).event,'fresh-source-reconciliation-request');assert.equal(JSON.stringify(r.state.collections[source]),before);
 }
});
test('reconciliation requires finalized exact original receipt and approved source program context before POST',async()=>{
 for(const finality of ['pending','failed','wrong-signature']){
  const r=reconcileFixture({finality});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
  await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));
  assert.equal(r.posts.length,1);assert.ok(r.rows.find(row=>row.event==='fresh-source-reconciliation-proof'));
 }
 const r=reconcileFixture({sourceChange:row=>row.programId=key(7)});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));assert.equal(r.posts.length,1);
});
test('same-original reconciliation is bounded by count and original deadline without replaying collection',async()=>{
 const r=reconcileFixture({transient:20});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
 for(let attempt=0;attempt<5;attempt++)assert.equal((await r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000})).status,503);
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));assert.equal(r.posts.length,6);
 const expired=reconcileFixture();await expired.ctx.api.post('/api/keeper/collect',{mint:expired.f.expected.mint});expired.f.advance(120001);
 await assert.rejects(expired.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:expired.f.expected.mint,signature:source},{auth:true,timeout:120000}));assert.equal(expired.posts.length,1);
 await assert.rejects(r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint}),/Only one/);
});
test('reconciliation response is journaled before identity proof checks and failed proof blocks settlement',async()=>{
 for(const mutate of [response=>response.data.signature='4'.repeat(88),response=>response.data.programId=key(7),response=>response.data.router=key(7)]){
  const r=reconcileFixture({responseChange:mutate});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
  await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));
  assert.equal(r.rows.at(-1).event,'fresh-source-reconciliation-response');
  await assert.rejects(r.ctx.api.post('/api/keeper/settle-v3',{mint:r.f.expected.mint,collectionSignature:source}));assert.equal(r.posts.length,2);
 }
});
test('uncertain reconciliation transport retains sanitized outcome and permits only bounded same-original reread',async()=>{
 const r=reconcileFixture({transportFailures:1});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});const recordedAt=r.state.collections[source].recordedAt;
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));
 assert.equal(r.rows.at(-1).event,'fresh-source-reconciliation-response');assert.equal(r.rows.at(-1).response.kind,'transport-failure');
 assert.equal((await r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000})).status,200);
 assert.equal(r.state.collections[source].recordedAt,recordedAt);assert.equal(r.state.collections[source].signedTransaction,'SYNTHETIC_KEEP_ORIGINAL_BYTES');assert(!JSON.stringify(r.rows).includes('SECRET_SENTINEL'));
});

test('reconciliation rechecks program context after awaited proof journaling before sending the same-original request',async()=>{
 let r;r=reconcileFixture({journalChange:row=>{if(row.event==='fresh-source-reconciliation-proof')r.ctx.config.programDataSha256='b'.repeat(64);}});
 await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}));assert.equal(r.posts.length,1);
});
test('reconciliation outcome journal failure cannot authorize settlement and only the same original can be reread',async()=>{
 let fail=true;const r=reconcileFixture({journalChange:row=>{if(fail&&row.event==='fresh-source-reconciliation-response')throw Error('offline journal failure');}});
 await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});const recordedAt=r.state.collections[source].recordedAt;
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000}),/offline journal failure/);
 await assert.rejects(r.ctx.api.post('/api/keeper/settle-v3',{mint:r.f.expected.mint,collectionSignature:source}));assert.equal(r.posts.length,2);
 fail=false;assert.equal((await r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},{auth:true,timeout:120000})).status,200);
 assert.equal(r.state.collections[source].recordedAt,recordedAt);assert.equal(r.state.collections[source].signedTransaction,'SYNTHETIC_KEEP_ORIGINAL_BYTES');
});


function payloadMutationFixture(operation,phase,mutate){
 const f=fixture(),posts=[];let input,options;
 const hook=name=>{if(name===phase&&input)mutate(input,options);};
 const ctx={api:{post:async(path,body,opts)=>{posts.push({path,input:structuredClone(body),options:{auth:opts?.auth,cookie:opts?.cookie,timeout:opts?.timeout}});return path.endsWith('/collect')
  ?{status:200,data:{mint:f.expected.mint,signature:source,status:'collected',onchainVerified:true,collectedLamports:10000}}
  :{status:200,data:{mint:f.expected.mint,collectionSignature:source,status:'finalized',settlementSignature:'4'.repeat(88)}};}}};
 controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,refreshCost:async info=>{if(info.operation===operation)hook('cost');return f.cost();},
  verifyLease:async info=>{if(info.operation===operation)hook('lease');return f.proof();},journal:async row=>{if(row.operation===operation&&row.event==='fresh-source-operation-admission')hook('journal');},now:f.now});
 return{f,ctx,posts,setInput:(body,opts)=>{input=body;options=opts;}};
}
test('collection snapshots its validated mint before awaited cost lease and admission journal callbacks',async()=>{
 for(const phase of ['cost','lease','journal']){
  const r=payloadMutationFixture('collect',phase,input=>{input.mint=key(7);}),input={mint:r.f.expected.mint},options={auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000};r.setInput(input,options);
  await r.ctx.api.post('/api/keeper/collect',input,options);assert.equal(input.mint,key(7));
  assert.deepEqual(r.posts[0].input,{mint:r.f.expected.mint});assert.deepEqual(r.posts[0].options,{auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000});
 }
});
test('settlement snapshots admitted mint and collection identity before awaited cost lease and journal callbacks',async()=>{
 for(const phase of ['cost','lease','journal']){
  const r=payloadMutationFixture('settle',phase,input=>{input.mint=key(7);input.collectionSignature='4'.repeat(88);});await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
  const input={mint:r.f.expected.mint,collectionSignature:source},options={auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000};r.setInput(input,options);
  await r.ctx.api.post('/api/keeper/settle-v3',input,options);assert.equal(input.collectionSignature,'4'.repeat(88));
  assert.deepEqual(r.posts[1].input,{mint:r.f.expected.mint,collectionSignature:source});assert.deepEqual(r.posts[1].options,options);
 }
});
test('reconciliation forwards immutable new-original snapshot when caller mutates request during request or proof journaling',async()=>{
 for(const phase of ['fresh-source-reconciliation-proof','fresh-source-reconciliation-request']){
  let input;const old='4'.repeat(88),r=reconcileFixture({journalChange:row=>{if(row.event===phase)input.signature=old;}});
  await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});r.state.collections[old]={...r.state.collections[source],signature:old,signedTransaction:'SYNTHETIC_OLD_ORIGINAL',recordedAt:'2026-01-01T00:00:00.000Z'};
  const oldBefore=JSON.stringify(r.state.collections[old]);input={mint:r.f.expected.mint,signature:source};let response;
  try{response=await r.ctx.api.post('/api/keeper/reconcile-v3-collection',input,{auth:true,timeout:120000});}catch{}
  const forwarded=r.posts.filter(row=>row.path==='/api/keeper/reconcile-v3-collection');assert.equal(forwarded.length,1);
  assert.deepEqual(forwarded[0].input,{mint:r.f.expected.mint,signature:source},'Old original must never receive the POST');
  assert.equal(JSON.stringify(r.state.collections[old]),oldBefore);assert.equal(input.signature,old);assert.equal(response?.status,200);
 }
});
test('protected payload snapshots reject unknown inherited accessor and non-JSON shapes without forwarding',async()=>{
 for(const operation of ['collect','settle'])for(const variant of ['unknown','inherited','accessor','toJSON']){
  const r=payloadMutationFixture(operation,'none',()=>{});if(operation==='settle')await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
  const plain=operation==='collect'?{mint:r.f.expected.mint}:{mint:r.f.expected.mint,collectionSignature:source};let body={...plain};
  if(variant==='unknown')body.extra='unapproved';if(variant==='inherited')body=Object.create(plain);
  if(variant==='accessor')Object.defineProperty(body,'mint',{enumerable:true,get:()=>r.f.expected.mint});
  if(variant==='toJSON')body.toJSON=()=>({mint:key(7)});
  await assert.rejects(r.ctx.api.post(operation==='collect'?'/api/keeper/collect':'/api/keeper/settle-v3',body,{auth:true}));assert.equal(r.posts.length,operation==='collect'?0:1);
 }
 const r=reconcileFixture();await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});const body={signature:source};Object.defineProperty(body,'mint',{enumerable:true,get:()=>r.f.expected.mint});
 await assert.rejects(r.ctx.api.post('/api/keeper/reconcile-v3-collection',body,{auth:true,timeout:120000}));assert.equal(r.posts.length,1);
});
test('protected requests retain original auth cookie and timeout options when caller changes options during awaited guards',async()=>{
 for(const operation of ['collect','settle']){
  const r=payloadMutationFixture(operation,'journal',(_input,options)=>{options.auth=false;options.cookie='MUTATED_COOKIE';options.timeout=999999;});
  if(operation==='settle')await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});
  const input=operation==='collect'?{mint:r.f.expected.mint}:{mint:r.f.expected.mint,collectionSignature:source},options={auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000};r.setInput(input,options);
  await r.ctx.api.post(operation==='collect'?'/api/keeper/collect':'/api/keeper/settle-v3',input,options);
  assert.deepEqual(r.posts.at(-1).options,{auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000});
 }
 let options;const r=reconcileFixture({journalChange:row=>{if(row.event==='fresh-source-reconciliation-proof'){options.auth=false;options.cookie='MUTATED_COOKIE';options.timeout=999999;}}});
 await r.ctx.api.post('/api/keeper/collect',{mint:r.f.expected.mint});options={auth:true,cookie:'SYNTHETIC_COOKIE',timeout:120000};
 await r.ctx.api.post('/api/keeper/reconcile-v3-collection',{mint:r.f.expected.mint,signature:source},options);
 const forwarded=r.posts.at(-1).options;assert.equal(forwarded.auth,true);assert.equal(forwarded.cookie,'SYNTHETIC_COOKIE');assert(forwarded.timeout>0&&forwarded.timeout<=120000);
});

test('payload snapshots preserve valid null-prototype JSON and own nonenumerable authentication options',async()=>{
 const r=payloadMutationFixture('collect','none',()=>{}),input=Object.assign(Object.create(null),{mint:r.f.expected.mint}),options={timeout:240000};
 Object.defineProperty(options,'auth',{value:true});Object.defineProperty(options,'cookie',{value:'SYNTHETIC_COOKIE'});
 await r.ctx.api.post('/api/keeper/collect',input,options);assert.deepEqual(r.posts[0].input,{mint:r.f.expected.mint});
 assert.deepEqual(r.posts[0].options,{auth:true,cookie:'SYNTHETIC_COOKIE',timeout:240000});
});
