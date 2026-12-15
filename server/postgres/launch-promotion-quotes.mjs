// Factory-owned sealed quotes. Public data/callbacks cannot create the private
// producer transition; receipts are bound to the factory's exact repository.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,NATIVE_MINT,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {richAssetsAddress} from '../../rich-assets.js';
import {deriveAgencyConfigV3,agencyProtocolSplit} from '../../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY} from '../../config/marketing-agency.js';
import {validateCustodyLaunchPromotionTerms} from '../custody-launch-promotion-policy.mjs';
import {allocationAuditHash as hash} from '../allocation-audit-hash.mjs';
import {launchServiceExact as exact} from '../custody-launch-service-quote.mjs';
import {requireLaunchPromotionQuoteMutation} from '../custody-launch-promotion-quote.mjs';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';
const receipts=new WeakMap(),clone=value=>structuredClone(value),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const bindingFields=['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority','runtimeReleaseDigest'];
const key=value=>assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical private promotion quote key required.');
export function requireLaunchPromotionQuoteCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual private promotion quote SQL receipt required.');return clone(saved.row);}
export function requireLaunchPromotionQuoteSnapshot(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository&&Number.isSafeInteger(saved.databaseNow)&&saved.databaseNow>0,'Actual private promotion quote SQL clock receipt required.');return clone({row:saved.row,databaseNow:saved.databaseNow});}
function scopeOf(value,issue){
 const s=exact(value,['binding','mint','payer','tier','quoteId',...(issue?['nonce']:[])]);s.binding=exact(s.binding,bindingFields);
 assert(typeof s.binding.generationId==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(s.binding.generationId),'Private promotion generation required.');
 for(const name of ['generationIdentityDigest','programDataSha256','runtimeReleaseDigest'])assert(hex(s.binding[name]),'Private promotion release binding required.');
 for(const name of ['programId','authority'])key(s.binding[name]);key(s.mint);key(s.payer);
 assert(['pro','premier'].includes(s.tier)&&typeof s.binding.genesisHash==='string','Private promotion tier/network required.');
 assert(s.quoteId===null||typeof s.quoteId==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(s.quoteId),'Exact private promotion quote ID required.');
 if(issue)assert(s.quoteId===null&&typeof s.nonce==='string'&&/^[a-f0-9]{16}$/.test(s.nonce),'Private promotion creation nonce required.');
 return s;
}
function validateRecord(row,s){
 if(!row)return null;
 assert(row.quote?.mint===s.mint&&row.quote?.payer===s.payer&&row.quote?.tier===s.tier,'Retained promotion original mint/payer/tier differs; replacement refused.');
 exact(row,['version','kind','id','binding','quote','nativeQuote','pricingEvidence','serviceFees','promotionPolicy','baseLaunchServicePolicySha256']);
 assert(row.version===1&&row.kind==='custody-launch-promotion-quote'&&same(row.binding,s.binding),'Retained promotion original release/deployment binding differs.');
 assert(typeof row.id==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(row.id)&&row.quote.id===row.id&&(s.quoteId===null||s.quoteId===row.id),'Retained promotion quote ID differs.');
 assert(row.quote.version===1&&row.quote.kind==='paid-v3-launch-promotion-quote'&&row.quote.cluster==='devnet'&&row.quote.genesisHash===s.binding.genesisHash
  &&Number.isSafeInteger(row.quote.amountTokens)&&row.quote.amountTokens>0&&hex(row.quote.serviceFeeHash)&&hex(row.quote.promotionPolicySha256)&&hex(row.baseLaunchServicePolicySha256),'Private promotion quote projection differs.');
 const created=Date.parse(row.quote.createdAt),expires=Date.parse(row.quote.expiresAt);
 assert(Number.isSafeInteger(created)&&Number.isSafeInteger(expires)&&expires-created===600000,'Private promotion original DB window differs.');
 const n=exact(row.nativeQuote,['slot','tokenProgram','tokenDecimals','burnBaseUnits','lookupAddress']);
 assert(Number.isSafeInteger(n.slot)&&n.slot>0&&n.tokenProgram===String(TOKEN_PROGRAM_ID)&&Number.isInteger(n.tokenDecimals)&&n.tokenDecimals>=0&&n.tokenDecimals<=18,'Private promotion native token metadata differs.');key(n.lookupAddress);
 assert(typeof n.burnBaseUnits==='string'&&/^[1-9]\d*$/.test(n.burnBaseUnits)&&BigInt(n.burnBaseUnits)<=0xffffffffffffffffn
  &&BigInt(n.burnBaseUnits)===BigInt(row.quote.amountTokens)*10n**BigInt(n.tokenDecimals),'Private promotion raw burn amount differs.');
 const {hash:evidenceHash,...evidence}=row.pricingEvidence||{};assert(hex(evidenceHash)&&hash(evidence)===evidenceHash,'Private promotion retained pricing evidence differs.');
 exact(evidence,['slot','blockTime','commitment','solUsd','finalizedMarket','routingObservation','accounts','payerTokenBalance']);
 assert(evidence.slot===n.slot&&evidence.commitment==='finalized'&&Number.isSafeInteger(evidence.blockTime)&&evidence.blockTime>0,'Private promotion finalized evidence slot differs.');
 const sol=exact(evidence.solUsd,['priceUsd','source','fetchedAt']),fetched=Date.parse(sol.fetchedAt),age=created-evidence.blockTime*1000;
 assert(sol.source==='coingecko'&&typeof sol.priceUsd==='number'&&Number.isFinite(sol.priceUsd)&&sol.priceUsd>0
  &&Number.isSafeInteger(fetched)&&created>=fetched&&created-fetched<=120000&&age>=0&&age<=MARKETING_AGENCY_POLICY.maxObservationAgeMs,'Private promotion native/SOL price capture freshness differs.');
 const market=exact(evidence.finalizedMarket,['market','pool','bondingCurve','baseReserve','quoteReserve','virtualQuoteReserve','spotPriceSol']);
 for(const name of ['baseReserve','quoteReserve','virtualQuoteReserve'])assert(typeof market[name]==='string'&&/^(0|[1-9]\d*)$/.test(market[name])&&BigInt(market[name])<=0xffffffffffffffffn,'Exact promotion reserve units required.');
 const price=(Number(market.quoteReserve)/1e9+Number(market.virtualQuoteReserve)/1e9)/(Number(market.baseReserve)/10**n.tokenDecimals);
 assert(price>0&&Number.isFinite(price)&&price===market.spotPriceSol&&row.quote.tokenPriceUsd===price*sol.priceUsd
  &&market.market===row.quote.market&&market.pool===row.quote.pool&&market.bondingCurve===row.quote.bondingCurve,'Private promotion finalized price/market differs.');
 const route=exact(evidence.routingObservation,['market','pool','bondingCurve','slot','authoritativePrice']);
 assert(route.authoritativePrice===false&&route.market===market.market&&route.pool===market.pool&&route.bondingCurve===market.bondingCurve&&Number.isSafeInteger(route.slot)&&route.slot>0,'Private promotion observational route differs.');
 const mint=new PublicKey(row.quote.fundedMint),payer=new PublicKey(s.payer),program=new PublicKey(s.binding.programId),pool=canonicalPumpPoolPda(mint,NATIVE_MINT);
 const names=[mint,bondingCurvePda(mint),pool,getAssociatedTokenAddressSync(mint,pool,true),getAssociatedTokenAddressSync(NATIVE_MINT,pool,true),
  richAssetsAddress(program),richAssetsAddress(program,row.quote.richAssetsRevision),deriveAgencyConfigV3(program).address,getAssociatedTokenAddressSync(mint,payer),n.lookupAddress].map(String);
 assert(Array.isArray(evidence.accounts)&&evidence.accounts.length===names.length,'Complete private promotion account evidence required.');
 for(const [index,entry]of evidence.accounts.entries()){
  exact(entry,['address','sha256']);assert(entry.address===names[index]&&(entry.sha256===null||hex(entry.sha256)),'Private promotion account evidence differs.');
  if([0,5,6,7,8,9].includes(index)||market.market==='pump-swap'&&[2,3,4].includes(index)||index===1&&market.bondingCurve!==null)assert(hex(entry.sha256),'Required private promotion native account evidence absent.');
 }
 assert(typeof evidence.payerTokenBalance==='string'&&/^(0|[1-9]\d*)$/.test(evidence.payerTokenBalance)
  &&BigInt(evidence.payerTokenBalance)<=0xffffffffffffffffn&&BigInt(evidence.payerTokenBalance)>=BigInt(n.burnBaseUnits),'Private promotion captured token balance differs.');
 const p=row.promotionPolicy,a=p?.promotionAgency,pins={generationId:s.binding.generationId,generationIdentityDigest:s.binding.generationIdentityDigest,
  genesisHash:s.binding.genesisHash,programId:s.binding.programId,programDataSha256:s.binding.programDataSha256,authority:s.binding.authority,
  baseLaunchServicePolicySha256:row.baseLaunchServicePolicySha256,fundedMint:row.quote.fundedMint,configuredPool:row.quote.configuredPool,richAssetsRevision:row.quote.richAssetsRevision,
  promotionPolicySha256:row.quote.promotionPolicySha256,serviceFees:row.serviceFees,agency:a&&{revision:a.revision,promotionRecipient:a.promotionRecipient,protocolUnits:a.protocolUnits,rules:a.rules}};
 validateCustodyLaunchPromotionTerms({terms:{mint:s.mint,creatorWallet:s.payer,cluster:'devnet',feeRouterProgramId:s.binding.programId,
  feeRouterInitialAuthority:s.binding.authority,protocolSplit:agencyProtocolSplit(a.protocolUnits),marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:a.revision,selectedAgents:a.selectedAgents},
  promotion:{tier:s.tier,amountTokens:row.quote.amountTokens,fundedMint:row.quote.fundedMint,quoteId:row.id}},policy:p,pins,quote:row.quote,now:created});
 return row;
}
export function createLaunchPromotionQuoteRepository(options){
 const {pool,ensureReady,assertOwned,assertIsolation,onPoison}=exact(options,['pool','ensureReady','assertOwned','assertIsolation','onPoison']);
 assert(pool&&[ensureReady,assertOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual private promotion quote repository factory required.');
 let stopped=false,poisoned=false,repository;const active=new Set(),poison=()=>{poisoned=true;onPoison();};
 const check=()=>{assert(!stopped&&!poisoned,'Promotion quote ownership unavailable.');assertOwned();};
 const run=work=>{const operation=trackProcessOperation('launch-promotion-quote-postgres',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function transaction(value,work){
  const s=scopeOf(value,Boolean(work));if(work)requireLaunchPromotionQuoteMutation(work);check();await ensureReady();check();
  const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client);check();}catch(error){poison();throw error;}};
  const durable=async()=>{const r=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];if(r?.sync!=='on'||r.fsync!=='on'||r.full!=='on'){poison();throw Error('Durable promotion quote storage required.');}};
  // Deliberately excludes tier: one launch/creator cannot mint competing paid originals.
  const entityKey=s.binding.generationIdentityDigest+':'+hash({domain:'private-launch-promotion-quote-v1',mint:s.mint,payer:s.payer});
  const read=async()=>validateRecord((await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchPromotionQuotes' AND entity_key=$1",[entityKey])).rows[0]?.payload||null,s);
  const clock=async()=>{const n=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);assert(Number.isSafeInteger(n)&&n>0,'Authoritative private promotion SQL clock required.');return n;};
  try{
   await isolated();await query(work?'BEGIN':'BEGIN READ ONLY');began=true;await durable();
   await query(work?'SELECT pg_advisory_xact_lock(81730421)':'SELECT pg_advisory_xact_lock_shared(81730421)');
   const registry=(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload,g=registry?.binding?.generation;
   assert(g&&same(s.binding,{generationId:g.generationId,generationIdentityDigest:registry.binding.generationIdentityDigest,genesisHash:g.genesisHash,
    programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,runtimeReleaseDigest:registry.activeRuntimeReleaseDigest}),'Actual private promotion quote current release/deployment binding differs.');
   let expected=await read();const databaseNow=await clock();
   if(work&&!expected){
    const quoteId=`launch_tier_${databaseNow}_${s.nonce}`,output=exact(work({databaseNow,quoteId}),['row']);assert(!output.then,'Synchronous private promotion quote transition required.');
    expected=validateRecord(output.row,s);assert(expected&&expected.id===quoteId&&expected.quote.createdAt===new Date(databaseNow).toISOString()
     &&expected.quote.expiresAt===new Date(databaseNow+600000).toISOString(),'Private promotion creation clock/identity differs.');
    await query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',['launchPromotionQuotes',entityKey,JSON.stringify(expected)]);
   }
   check();await durable();await isolated();check();committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Private promotion quote COMMIT acknowledgement unavailable.');began=false;
   check();await isolated();check();const row=work?await read():expected;assert(same(row,expected),'Private promotion quote committed full readback differs.');
   const receipt=Object.freeze({});receipts.set(receipt,{repository,row:clone(row),databaseNow});return {row:clone(row),receipt};
  }catch(error){
   const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'launch-promotion-quote-finalizer'});};
   if(committing)uncertain();if(began){try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}}throw error;
  }finally{client.release();}
 }
 repository=Object.freeze({read:value=>run(()=>transaction(value)),issue(value,work){try{requireLaunchPromotionQuoteMutation(work);}catch(error){return Promise.reject(error);}return run(()=>transaction(value,work));},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
