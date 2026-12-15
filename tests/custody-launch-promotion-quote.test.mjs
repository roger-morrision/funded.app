import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,NATIVE_MINT,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {richAssetsAddress} from '../rich-assets.js';
import {deriveAgencyConfigV3,agencyProtocolUnits} from '../agency-mint-router-v3.js';
import {newLaunchAgencySelection} from '../config/marketing-agency.js';
import {DEFAULT_AGENCY_RULES} from '../config/agency-rules.js';
import {DEFAULT_SERVICE_FEES} from '../service-fees.js';
import {serviceFeeSnapshot} from '../server/service-fees.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
const producer=await import('../server/custody-launch-promotion-quote.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return null;throw e;});
const sql=await import('../server/postgres/launch-promotion-quotes.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return null;throw e;});
const api=()=>{assert.ok(producer&&sql,'Actual private promotion quote modules required.');return {producer,sql};};
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey),now=1800000000000,clone=value=>structuredClone(value);
function record(scope){
 const b=scope.binding,mint=Keypair.fromSeed(new Uint8Array(32).fill(15)).publicKey,payer=Keypair.fromSeed(new Uint8Array(32).fill(14)).publicKey,
  pool=canonicalPumpPoolPda(mint,NATIVE_MINT),curve=bondingCurvePda(mint),program=Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey,lookupAddress=key(20);
 const serviceFees={policy:{...DEFAULT_SERVICE_FEES},revision:0},id='launch_tier_1800000000000_0123456789abcdef';
 const promotionPolicy={version:1,kind:'paid-v3-launch-promotion',cluster:'devnet',genesisHash:b.genesisHash,generationId:b.generationId,
  generationIdentityDigest:b.generationIdentityDigest,programId:b.programId,programDataSha256:b.programDataSha256,authority:b.authority,
  baseLaunchServicePolicySha256:'d'.repeat(64),fundedMint:String(mint),configuredPool:String(pool),richAssetsRevision:'1',allowedTiers:['pro','premier'],
  promotionAgency:{revision:'1',promotionRecipient:key(16),protocolUnits:agencyProtocolUnits(),rules:clone(DEFAULT_AGENCY_RULES),selectedAgents:newLaunchAgencySelection({promotion:true})}};
 const quote={version:1,kind:'paid-v3-launch-promotion-quote',id,cluster:'devnet',genesisHash:b.genesisHash,tier:'pro',payer:scope.payer,mint:scope.mint,
  fundedMint:String(mint),richAssetsRevision:'1',configuredPool:String(pool),market:'pump-curve',pool:null,bondingCurve:String(curve),amountTokens:500,usd:150,
  tokenPriceUsd:0.3,serviceFeeHash:serviceFeeSnapshot({adminSettings:{serviceFees}}).hash,promotionPolicySha256:'e'.repeat(64),createdAt:new Date(now).toISOString(),expiresAt:new Date(now+600000).toISOString()};
 const addresses=[mint,curve,pool,getAssociatedTokenAddressSync(mint,pool,true),getAssociatedTokenAddressSync(NATIVE_MINT,pool,true),
  richAssetsAddress(program),richAssetsAddress(program,'1'),deriveAgencyConfigV3(program).address,getAssociatedTokenAddressSync(mint,payer),lookupAddress];
 const evidence={slot:1000,blockTime:now/1000,commitment:'finalized',solUsd:{priceUsd:1,source:'coingecko',fetchedAt:new Date(now).toISOString()},
  finalizedMarket:{market:'pump-curve',pool:null,bondingCurve:String(curve),baseReserve:'1000000000',quoteReserve:'300000000000',virtualQuoteReserve:'0',spotPriceSol:0.3},
  routingObservation:{market:'pump-curve',pool:null,bondingCurve:String(curve),slot:1000,authoritativePrice:false},
  accounts:addresses.map((address,index)=>({address:String(address),sha256:[2,3,4].includes(index)?null:'f'.repeat(64)})),payerTokenBalance:'1000000000'};
 return {version:1,kind:'custody-launch-promotion-quote',id,binding:b,quote,nativeQuote:{slot:1000,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:6,burnBaseUnits:'500000000',lookupAddress},
  pricingEvidence:{...evidence,hash:allocationAuditHash(evidence)},serviceFees,promotionPolicy,baseLaunchServicePolicySha256:'d'.repeat(64)};
}
function fixture(){
 const binding={generationId:'promotion-fixture',generationIdentityDigest:'a'.repeat(64),genesisHash:SOLANA_GENESIS.devnet,
  programId:key(11),programDataSha256:'b'.repeat(64),authority:key(12),runtimeReleaseDigest:'c'.repeat(64)};
 const scope={binding,mint:key(13),payer:key(14),tier:'pro',quoteId:null};
 const registry={binding:{generationIdentityDigest:binding.generationIdentityDigest,generation:{generationId:binding.generationId,
  genesisHash:binding.genesisHash,deployment:{programId:binding.programId,programDataSha256:binding.programDataSha256,authority:binding.authority}}},activeRuntimeReleaseDigest:binding.runtimeReleaseDigest};
 let touched=0,poisons=0,checks=0,fault=null;const queries=[];
 const client={async query(text){queries.push(text);
  if(text==='COMMIT'||text==='ROLLBACK'){if(fault===text+'-lost')throw Error('synthetic '+text+' acknowledgement loss');return {command:fault===text+'-wrong'?'UNKNOWN':text};}
  if(text.includes("current_setting('synchronous_commit')"))return {rows:[{sync:'on',fsync:'on',full:'on'}]};
  if(text.includes("generation_registry"))return {rows:[{payload:clone(registry)}]};
  if(text.includes('clock_timestamp()'))return {rows:[{now_ms:String(now)}]};
  if(text.includes("WHERE bucket='launchPromotionQuotes'"))return {rows:[]};
  return {rows:[]};},release(){}};
 const repository=api().sql.createLaunchPromotionQuoteRepository({pool:{async connect(){touched++;return client;}},ensureReady:async()=>{},assertOwned(){},
  assertIsolation:async()=>{checks++;},onPoison(){poisons++;}});
 return {scope,registry,queries,repository,client,setFault:value=>fault=value,counts:()=>({touched,poisons,checks})};
}

test('private promotion producer rejects caller loaders price overrides and copied owners before getters or network access',()=>{
 const {producer}=api();let reads=0;
 for(const name of ['store','connection','env','policy','loadAssets','readPrice','readSolUsd','fetchImpl','clock','amountTokens','nativeQuote']){
  const options={custodyResident:{}};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('caller getter');}});
  assert.throws(()=>producer.createCustodyLaunchPromotionQuoteProducer(options),/exact/i);
 }
 assert.throws(()=>producer.createCustodyLaunchPromotionQuoteProducer({custodyResident:{}}),/actual private isolated/i);
 assert.equal(reads,0);
});

test('public promotion quote JSON and caller mutation callbacks cannot mint private SQL or producer provenance',async()=>{
 const {producer,sql}=api(),f=fixture();
 assert.throws(()=>producer.requireLaunchPromotionQuoteMutation(()=>({row:{}})),/actual private/i);
 for(const value of [{},{kind:'custody-launch-promotion-quote'},{quote:{paid:true}}]){
  assert.throws(()=>sql.requireLaunchPromotionQuoteCommit(value,f.repository),/actual private/i);
  assert.throws(()=>sql.requireLaunchPromotionQuoteSnapshot(value,f.repository),/actual private/i);
 }
 await assert.rejects(f.repository.issue({...f.scope,nonce:'0'.repeat(16)},()=>({row:{}})),/actual private/i);
 assert.equal(f.counts().touched,0);
});

test('private promotion SQL scopes refuse accessors and incomplete release identity before any connection',async()=>{
 const f=fixture();let reads=0;Object.defineProperty(f.scope.binding,'authority',{enumerable:true,get(){reads++;throw Error('getter');}});
 await assert.rejects(f.repository.read(f.scope),/exact|data|accessor/i);assert.equal(reads,0);assert.equal(f.counts().touched,0);
 const g=fixture();delete g.scope.binding.runtimeReleaseDigest;await assert.rejects(g.repository.read(g.scope),/exact|release|binding/i);assert.equal(g.counts().touched,0);
});

test('logical private promotion read uses the permanent mint payer identity with current SQL clock and returns an unforgeable repository receipt',async()=>{
 const f=fixture(),value=await f.repository.read(f.scope),snapshot=api().sql.requireLaunchPromotionQuoteSnapshot(value.receipt,f.repository);
 assert.equal(snapshot.row,null);assert.equal(snapshot.databaseNow,now);
 assert.equal(f.queries[0],'BEGIN READ ONLY');
 assert(f.queries.indexOf('SELECT pg_advisory_xact_lock_shared(81730421)')<f.queries.findIndex(q=>q.includes('generation_registry')));
 assert.equal(f.queries.at(-1),'COMMIT');assert.equal(f.counts().checks,3);
 assert.throws(()=>api().sql.requireLaunchPromotionQuoteCommit({...value.receipt},f.repository),/actual private/i);
 assert.throws(()=>api().sql.requireLaunchPromotionQuoteCommit(value.receipt,{}),/actual private/i);
});

test('private promotion SQL retained tier cannot be changed and expired originals are not deleted or refreshed',async()=>{
 const f=fixture(),query=f.client.query.bind(f.client),rows=[];
 f.client.query=async text=>{if(text.includes("WHERE bucket='launchPromotionQuotes'")){rows.push(text);return {rows:[{payload:{version:1,kind:'custody-launch-promotion-quote',id:'launch_tier_1800000000000_0123456789abcdef',binding:f.scope.binding,
  quote:{mint:f.scope.mint,payer:f.scope.payer,tier:'premier'}}}]};}return query(text);};
 await assert.rejects(f.repository.read(f.scope),/tier|retained|original/i);
 assert(rows.length===1);assert(!f.queries.some(q=>/DELETE|UPDATE|INSERT/.test(q)));
});

test('private promotion SQL current registry release drift denies read without manufacturing a fresh quote',async()=>{
 const f=fixture();f.registry.activeRuntimeReleaseDigest='d'.repeat(64);
 await assert.rejects(f.repository.read(f.scope),/release|binding|epoch/i);
 assert(f.queries.includes('ROLLBACK'));assert(!f.queries.some(q=>/INSERT|DELETE|UPDATE/.test(q)));assert.equal(f.counts().poisons,0);
});

test('logical private promotion SQL receipts preserve expired immutable data but refuse internally conflicting native price and raw-unit metadata',async()=>{
 for(const mutate of [null,r=>r.nativeQuote.slot++,r=>r.nativeQuote.burnBaseUnits='1',r=>r.nativeQuote.tokenDecimals++,
  r=>r.quote.tokenPriceUsd=0.4,r=>r.pricingEvidence.solUsd.source='server-config',r=>r.pricingEvidence.accounts[0].sha256=null]){
  const f=fixture(),r=record(f.scope),query=f.client.query.bind(f.client);if(mutate)mutate(r);
  const {hash:oldHash,...evidence}=r.pricingEvidence;r.pricingEvidence.hash=allocationAuditHash(evidence);
  f.client.query=async text=>text.includes("WHERE bucket='launchPromotionQuotes'")?{rows:[{payload:clone(r)}]}:!mutate&&text.includes('clock_timestamp()')?{rows:[{now_ms:String(now+600001)}]}:query(text);
  if(mutate)await assert.rejects(f.repository.read(f.scope));
  else{const value=await f.repository.read(f.scope),saved=api().sql.requireLaunchPromotionQuoteSnapshot(value.receipt,f.repository);
   assert.deepEqual(saved.row,r);assert(saved.databaseNow>Date.parse(r.quote.expiresAt));assert(!f.queries.some(q=>/DELETE|UPDATE|INSERT/.test(q)));}
 }
});

test('logical private promotion finalizer uncertainty poisons ownership and remains a process drain failure',async()=>{
 for(const fault of ['COMMIT-lost','COMMIT-wrong','ROLLBACK-lost','ROLLBACK-wrong']){
  const f=fixture();f.setFault(fault);if(fault.startsWith('ROLLBACK'))f.registry.activeRuntimeReleaseDigest='d'.repeat(64);
  await assert.rejects(f.repository.read(f.scope));assert(f.counts().poisons>0);
  await assert.rejects(f.repository.read(f.scope),/ownership|unavailable/i);
 }
 await assert.rejects(processLifecycle.drain(['operation']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});
