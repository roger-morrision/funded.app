import test from 'node:test';import assert from 'node:assert/strict';
import {PublicKey,Keypair,SystemProgram} from '@solana/web3.js';
import {createKeeperCollectionRoutes} from '../server/routes/keeper-collection.mjs';
import {createChain} from '../scripts/devnet-e2e/chain.mjs';
import * as trade from '../scripts/devnet-e2e/fresh-native-trade.mjs';
const mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',key=n=>new PublicKey(Buffer.alloc(32,n)).toBase58();
function fixture(status=null,{prior,paused=false}={}){
 const state={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creator:key(9),pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:key(8),router:key(9)}}},
  collections:prior?{[prior.signature]:structuredClone(prior)}:{},v3Settlements:{},alerts:status?{[`fee-collect:${mint}`]:{mint,status,signature:prior?.signature}}:{}};
 const handler=createKeeperCollectionRoutes({solanaCluster:'devnet',env:paused?{FUNDED_FEE_COLLECTION_PAUSED_MINTS:mint}:{},requireAuthorized:()=>true,
  store:{read:async()=>state},respond:(res,status,data)=>Object.assign(res,{status,data})});
 const calls=[];return{state,calls,ctx:{api:{hasToken:()=>true,get:async path=>{calls.push(path);assert.equal(path,'/api/keeper/collection-candidates','No service fees, auth or buy preparation');
  const res={};await handler({method:'GET'},res,new URL('http://offline'+path));return res;}}}};
}
const enabled=process.env.FUNDED_V3_COLLECTION_ENABLED;process.env.FUNDED_V3_COLLECTION_ENABLED='true';
test.after(()=>{if(enabled===undefined)delete process.env.FUNDED_V3_COLLECTION_ENABLED;else process.env.FUNDED_V3_COLLECTION_ENABLED=enabled;});
test('actual fresh trade refuses keeper review lock before service fees, wallet auth or buy preparation',async()=>{
 const f=fixture('review-required');f.ctx.dryRun=false;f.ctx.config={programId:key(8),programDataSha256:'a'.repeat(64)};
 f.ctx.chain={programDataSha256:async()=>f.ctx.config.programDataSha256,connection:{getSlot:async()=>123}};
 await assert.rejects(trade.executeFreshNativeTrade({ctx:f.ctx,mint,journal:async()=>{throw Error('No journal expected');}}),/collection.*(ready|blocked|reconcil)|reconcil.*collection/i);
 assert.deepEqual(f.calls,['/api/keeper/collection-candidates']);
});
test('real candidate blocking statuses require original reconciliation without journal mutation',async()=>{
 assert.equal(typeof trade.requireFreshCollectionReadiness,'function');
 for(const status of ['review-required','executing','unrecognized-state','awaiting-creator-settlement']){
  const f=fixture(status),before=JSON.stringify(f.state);await assert.rejects(trade.requireFreshCollectionReadiness(f.ctx,mint));assert.equal(JSON.stringify(f.state),before);assert.deepEqual(f.calls,['/api/keeper/collection-candidates']);
 }
 const f=fixture(null,{paused:true});await assert.rejects(trade.requireFreshCollectionReadiness(f.ctx,mint));
});
test('readiness requires unique eligible mint, explicit recognized status and complete Devnet snapshot',async()=>{
 assert.equal(typeof trade.requireFreshCollectionReadiness,'function');
 const base={cluster:'devnet',mints:[{mint,scope:'per-mint-v3',collectionStatus:null}],pendingV3Collections:[],pendingV3Settlements:[]};
 for(const mutate of [r=>delete r.mints,r=>r.mints=[],r=>delete r.mints[0].collectionStatus,r=>r.mints.push({...r.mints[0]}),r=>r.cluster='mainnet-beta',
  r=>delete r.pendingV3Collections,r=>r.pendingV3Settlements={},r=>r.pendingV3Collections.push(null),r=>r.pendingV3Settlements.push({}),r=>r.mints[0].scope='legacy',r=>r.pendingV3Collections.push({mint,signature:'2'.repeat(88)}),r=>r.pendingV3Settlements.push({mint,collectionSignature:'2'.repeat(88)})]){
  const row=structuredClone(base);mutate(row);await assert.rejects(trade.requireFreshCollectionReadiness({api:{get:async()=>({status:200,data:row})}},mint));
 }
 for(const status of [null,'complete','nothing-to-collect','no-fees','retryable-before-submission'])await trade.requireFreshCollectionReadiness(fixture(status).ctx,mint);
});
test('exact pending original blocks buy and only independently terminal producer state releases readiness',async()=>{
 assert.equal(typeof trade.requireFreshCollectionReadiness,'function');const signature='2'.repeat(88),prior={mint,signature,router:key(9),programId:key(8),scope:'per-mint-v3',cluster:'devnet',status:'verification-pending',
  collectedLamports:0,onchainVerified:false,attribution:'unverified',slot:10,signedTransaction:'SYNTHETIC_KEEP_BYTES',recordedAt:'2026-01-01T00:00:00.000Z'};
 const f=fixture('review-required',{prior}),before=JSON.stringify(f.state);await assert.rejects(trade.requireFreshCollectionReadiness(f.ctx,mint));assert.equal(JSON.stringify(f.state),before);
 // Admission never writes reconciliation; model independently verified terminal state here.
 f.state.collections[signature].status='no-fees';await trade.requireFreshCollectionReadiness(f.ctx,mint);
 assert.equal(f.state.collections[signature].signedTransaction,prior.signedTransaction);assert.equal(f.state.collections[signature].recordedAt,prior.recordedAt);
});
test('lock after preparation is rechecked through actual chain hook before signer, journal or broadcast',async()=>{
 assert.equal(typeof trade.createFreshNativeTradeSigningGuard,'function');const f=fixture(null),payer=Keypair.fromSeed(Buffer.alloc(32,1));await trade.requireFreshCollectionReadiness(f.ctx,mint);
 f.state.alerts[`fee-collect:${mint}`]={mint,status:'review-required'};let signed=0,persisted=0,sent=0,admission=0;
 const signer={publicKey:payer.publicKey,get secretKey(){signed++;throw Error('Signer unreachable');}},connection={getBalance:async()=>200000000,
  getLatestBlockhash:async()=>({blockhash:key(7),lastValidBlockHeight:99}),sendRawTransaction:async()=>{sent++;throw Error('No broadcast');}};
 const beforeSign=trade.createFreshNativeTradeSigningGuard({ctx:f.ctx,mint,payer:payer.publicKey,before:200000000,connection,
  quote:{id:'offline-quote',expiresAt:new Date(Date.now()+60000).toISOString()},beforeBuySigning:async()=>{admission++;}});
 const chain=createChain(connection,{beforeSign,persistSigned:async()=>{persisted++;}});
 await assert.rejects(chain.sendFinalized([SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:new PublicKey(key(3)),lamports:1})],[signer]));
 assert.deepEqual({signed,persisted,sent,admission},{signed:0,persisted:0,sent:0,admission:0});assert.equal(f.calls.length,2);
});

test('ready final signing guard preserves caller lease admission and rejects a quote expired during that await',async()=>{
 const f=fixture(null),payer=Keypair.fromSeed(Buffer.alloc(32,1)),quote={id:'offline-quote',expiresAt:new Date(Date.now()+60000).toISOString()},seen=[];
 const guard=trade.createFreshNativeTradeSigningGuard({ctx:f.ctx,mint,payer:payer.publicKey,before:200000000,connection:{getBalance:async()=>200000000},quote,
  beforeBuySigning:async details=>{seen.push(details);quote.expiresAt=new Date(Date.now()-1).toISOString();}});
 await assert.rejects(guard({block:{blockhash:key(7)}}),/quote expired/);assert.equal(seen.length,1);assert.equal(seen[0].mint,mint);assert.equal(seen[0].payer,payer.publicKey.toBase58());assert.equal(seen[0].quoteId,'offline-quote');
});

test('real candidate projection surfaces every ambiguous original blocked by POST and stops before funded buy',async()=>{
 const signature='2'.repeat(88);
 for(const fields of [{status:'collected',onchainVerified:false},{status:'failed'},
  {status:'no-fees',collectedLamports:'0'},{status:'collected',cluster:'mainnet-beta'}]){
  const original={mint,signature,router:key(9),programId:key(8),scope:'per-mint-v3',cluster:'devnet',status:'collected',onchainVerified:false,
   collectedLamports:100,attribution:'unverified',slot:10,signedTransaction:'SYNTHETIC_AMBIGUOUS_ORIGINAL',recordedAt:'2026-01-01T00:00:00.000Z',...fields};
  const f=fixture(null,{prior:original}),before=JSON.stringify(f.state),response=await f.ctx.api.get('/api/keeper/collection-candidates');
  assert.equal(response.data.mints[0].collectionStatus,'review-required','An ambiguous original cannot be advertised ready');
  await assert.rejects(trade.requireFreshCollectionReadiness(f.ctx,mint));assert.equal(JSON.stringify(f.state),before);
  f.ctx.dryRun=false;f.ctx.config={programId:key(8),programDataSha256:'a'.repeat(64)};
  f.ctx.chain={programDataSha256:async()=>f.ctx.config.programDataSha256,connection:{getSlot:async()=>123}};
  await assert.rejects(trade.executeFreshNativeTrade({ctx:f.ctx,mint,journal:async()=>{throw Error('No buy journal');}}),/collection.*(ready|blocked|reconcil)/i);
  assert(f.calls.every(path=>path==='/api/keeper/collection-candidates'));
 }
});

function unrelatedPendingFixture({array='pendingV3Collections',otherMint=key(20),signature='2'.repeat(88)}={}){
 const f=fixture(null),launch=structuredClone(f.state.launches[mint]);launch.mint=otherMint;f.state.launches[otherMint]=launch;
 f.state.collections['2'.repeat(88)]={mint:otherMint,signature,router:key(9),programId:key(8),scope:'per-mint-v3',cluster:'devnet',
  status:array==='pendingV3Collections'?'verification-pending':'collected',onchainVerified:true,attribution:'mint-verified',collectedLamports:100,claimId:'a'.repeat(64)};
 return f;
}
test('real producer pending rows require canonical mint and actual per-array collection identity even for unrelated mints',async()=>{
 for(const descriptor of [{otherMint:' '},{otherMint:'not-a-public-key'},{otherMint:' '+key(20)},
  {signature:' '},{signature:'not-a-signature'},{array:'pendingV3Settlements',signature:undefined},{array:'pendingV3Settlements',signature:' '}]){
  // Explicit undefined must survive the fixture default to exercise a real missing settlement identity.
  const f=unrelatedPendingFixture(descriptor);if(Object.hasOwn(descriptor,'signature')&&descriptor.signature===undefined)delete f.state.collections['2'.repeat(88)].signature;
  const before=JSON.stringify(f.state),produced=await f.ctx.api.get('/api/keeper/collection-candidates');
  const array=descriptor.array||'pendingV3Collections';assert.equal(produced.data[array].length,1,'Fixture must reach actual producer projection');
  await assert.rejects(trade.requireFreshCollectionReadiness(f.ctx,mint));assert.equal(JSON.stringify(f.state),before);
 }
 for(const array of ['pendingV3Collections','pendingV3Settlements'])await trade.requireFreshCollectionReadiness(unrelatedPendingFixture({array}).ctx,mint);
});
test('pending snapshot rejects missing or contradictory per-array signature aliases from a real producer baseline',async()=>{
 for(const array of ['pendingV3Collections','pendingV3Settlements'])for(const variant of ['missing','conflicting','malformed-alias']){
  const f=unrelatedPendingFixture({array}),response=await f.ctx.api.get('/api/keeper/collection-candidates'),row=response.data[array][0];
  const required=array==='pendingV3Collections'?'signature':'collectionSignature',alias=required==='signature'?'collectionSignature':'signature';
  if(variant==='missing')delete row[required];else row[alias]=variant==='conflicting'?'3'.repeat(88):null;
  await assert.rejects(trade.requireFreshCollectionReadiness({api:{get:async()=>response}},mint));
 }
});
