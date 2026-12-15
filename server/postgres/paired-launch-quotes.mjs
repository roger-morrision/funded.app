// Primary writer only. No browser inputs identify a second row for the same
// mint. The authoritative SQL clock and all quote writes stay inside this factory.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {randomBytes} from 'node:crypto';
import {allocationAuditHash as hash} from '../allocation-audit-hash.mjs';
import {custodyHash,decodeCustodyWire} from '../custody-native-costs.mjs';
import {processLifecycle,trackProcessOperation} from '../process-lifecycle.mjs';
import {pairedFields,pairedKey,pairedLaunchBinding,pairedDigest,pairedLaunchInput,pairedQuoteDenied} from '../custody-paired-launch-policy.mjs';
import {verifyRetainedPairedLaunchWire} from '../custody-paired-launch-wire.mjs';
import {consumePairedLaunchQuoteTransition,requirePairedLaunchQuoteSelector} from '../custody-paired-launch-quote.mjs';

const receipts=new WeakMap(),clone=value=>structuredClone(value);
export function requirePairedLaunchQuoteSnapshot(receipt,repository){
 const saved=receipts.get(receipt);
 assert(saved&&saved.repository===repository,'Actual paired quote reader receipt required.');
 return clone(saved.snapshot);
}
export function pairedLaunchQuoteEntityKey(binding,mint){
 pairedDigest(binding.generationIdentityDigest);pairedKey(mint);
 return binding.generationIdentityDigest+':'+hash({domain:'private-paired-launch-quote-v1',mint});
}
function scopeOf(value,repository){
 const guard=requirePairedLaunchQuoteSelector(value,repository);
 const s=pairedFields(value,'binding mint payer quoteMint preparationId quoteId');
 s.guard=guard;
 s.binding=pairedLaunchBinding(s.binding);
 for(const k of [s.mint,s.payer,s.quoteMint])pairedKey(k);
 assert(typeof s.preparationId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s.preparationId));
 assert(s.quoteId===null||typeof s.quoteId==='string'&&/^launch_paired_\d{1,16}_[a-f0-9]{16}$/.test(s.quoteId));
 return s;
}
function walletAlias(s){
 const {runtimeReleaseDigest,...binding}=s.binding;
 return custodyHash({kind:'protected-v3-launch-wallet',binding,mint:s.mint});
}
function requirePinnedCapture(s,row){
 // The selector owner binds the complete policy + file hash and the complete
 // deployment, including base-service and agency pins. Cross-bind the SDK
 // inputs as well: Global membership alone does not select a fee destination.
 s.guard(row);
 const {policy:p,capture:c}=row;
 for(const name of ['quoteMint','tokenProgram','decimals','feeRecipient','buybackFeeRecipient'])
  assert(c.terms[name]===p[name],'Paired policy pin differs from the captured asset or recipient.');
 for(const name of ['cluster','metadataOrigin','lookupTable','lookupAuthority','lookupTableHash'])
  assert(c.deployment[name]===p[name],'Paired policy pin differs from the captured deployment.');
 // Generation, price mode and spending ceiling are checked below. The actual
 // insert clock enforces maxObservationAgeMs. At replay the original window
 // must still have admitted a possible insert, independent of today's clock.
 const observed=row.blockTime*1000;
 assert(Number.isSafeInteger(observed)&&Date.parse(row.createdAt)-observed<=p.maxObservationAgeMs
  &&observed+60000<Date.parse(row.expiresAt),'Paired policy pin excludes this historical observation.');
}
function rowFor(value,s){
 if(value===null)return null;
 const row=pairedFields(value,'version kind id binding input policySha256 policy metadataStatementHash blockTime createdAt expiresAt capture wire commitmentHash');
 const {commitmentHash,...content}=row;
 assert(hash(content)===commitmentHash&&row.version===1&&row.kind==='paired-v3-launch-quote'&&same(row.binding,s.binding),
  'Retained paired quote content or release differs.');
 requirePinnedCapture(s,row);
 const i=pairedLaunchInput(row.input),c=row.capture,w=row.wire,p=row.policy;
 assert(i.mint===s.mint&&i.payer===s.payer&&i.preparationId===s.preparationId&&i.quoteMint===s.quoteMint
  &&(s.quoteId===null||row.id===s.quoteId),'Permanent paired mint quote identity differs.');
 pairedDigest(row.metadataStatementHash);pairedDigest(row.policySha256);
 const created=Date.parse(row.createdAt),expires=Date.parse(row.expiresAt);
 assert(Number.isSafeInteger(created)&&created>0&&expires-created===600000&&row.createdAt===new Date(created).toISOString()
  &&row.expiresAt===new Date(expires).toISOString()&&Number.isSafeInteger(row.blockTime)&&row.blockTime>0);
 assert(typeof row.id==='string'&&/^launch_paired_\d+_[a-f0-9]{16}$/.test(row.id)&&row.id.split('_')[2]===String(created));
 assert(c.service.createdAt===row.createdAt&&c.service.expiresAt===row.expiresAt&&c.service.payer===i.payer&&c.service.mint===i.mint
  &&c.service.id==='launch_service_'+created+'_'+row.id.slice(-16)&&c.service.amountLamports===c.deployment.serviceAmountLamports
  &&c.service.policyHash===c.deployment.servicePolicyHash&&c.service.recipient===c.deployment.serviceRecipient);
 for(const name of ['mint','payer','quoteMint','communityAllocation','creatorWalletPercent','holderAirdropPercent'])assert.equal(c.terms[name],i[name]);
 for(const name of ['programId','programDataSha256','authority','generationId','generationIdentityDigest','genesisHash'])
  assert(c.deployment[name]===s.binding[name]&&p[name]===s.binding[name]);
 assert(c.native.commitment==='finalized'&&p.pricingMode==='exact-sdk-price-v1'&&p.quoteMint===i.quoteMint&&p.tokenProgram===w.tokenProgram
  &&w.quoteMint===i.quoteMint&&w.payer===i.payer&&w.mint===i.mint&&w.reserveBaseUnits===String(BigInt(i.communityAllocation)*10_000_000_000_000n)
  &&w.maximumQuoteUnits===w.quotedQuoteUnits&&w.maximumQuoteUnits===c.terms.maximumQuoteUnits&&w.quotedQuoteUnits===c.terms.quotedQuoteUnits
  &&BigInt(w.maximumQuoteUnits)>0n&&BigInt(w.maximumQuoteUnits)<=BigInt(p.maximumQuoteUnits)
  &&w.packetBytes<=1232&&w.blockhash===c.native.blockhash&&w.lastValidBlockHeight===c.native.lastValidBlockHeight);
 for(const name of Object.keys(pairedQuoteDenied))if(name!=='activationAuthorized')assert.equal(w[name],false);
 const wire=decodeCustodyWire(w.unsignedTransactionBase64),message=wire.transaction.message;
 assert(w.captureHash===hash(c)&&wire.messageHash===w.messageHash&&wire.raw.length===w.packetBytes&&wire.signatures.length===0
  &&same(wire.requiredSigners,[i.payer,i.mint])&&message.version===0&&message.recentBlockhash===w.blockhash
  &&message.addressTableLookups.length===1&&String(message.addressTableLookups[0].accountKey)===p.lookupTable
  &&p.lookupTable===w.lookupTable&&w.lookupTable===c.deployment.lookupTable,'Original paired capture or unsigned wire differs.');
 return row;
}
// Recheck absence and freshness at the actual write, after acquiring both
// locks. Also required before activation: every other fresh wallet producer
// must reject this bucket under the same preparation lock.
const insertSQL=`WITH moment AS MATERIALIZED (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS n)
 INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload)
 SELECT 'launchPairedQuotes',$1,$2::jsonb FROM moment
 WHERE n >= $8::bigint AND n + 60000 < $9::bigint AND n BETWEEN $10::bigint AND $10::bigint + $11::bigint
 AND EXISTS (SELECT 1 FROM funded_private.sealed_entities WHERE bucket='devnetGenerationLaunchPreparations'
  AND entity_key=$3 AND payload->>'mint'=$3 AND payload->>'id'=$4 AND payload->>'creator'=$5 AND payload->>'metadataStatementHash'=$6
  AND payload->>'kind'='protected-v3-launch' AND payload#>>'{creatorAuthorization,kind}'='wallet-metadata-v1')
 AND NOT EXISTS (SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=$7)
 AND NOT EXISTS (SELECT 1 FROM funded_private.sealed_entities WHERE bucket='devnetGenerationSources' AND entity_key='protected-v3-launch:' || $3)
 RETURNING entity_key`;

export function createPairedLaunchQuoteRepository(options){
 const {pool,ensureReady,assertOwned,assertIsolation,onPoison}=pairedFields(options,'pool ensureReady assertOwned assertIsolation onPoison');
 assert(pool&&[ensureReady,assertOwned,assertIsolation,onPoison].every(fn=>typeof fn==='function'));
 const active=new Set();let repository,stopped=false,poisoned=false;
 const poison=()=>{if(!poisoned){poisoned=true;onPoison();}};
 const run=work=>{
  const op=trackProcessOperation('paired-launch-quote-postgres',work);
  active.add(op);void op.then(()=>active.delete(op),()=>active.delete(op));return op;
 };
 async function transaction(s,transition=null){
  const check=()=>{assert(!stopped&&!poisoned,'Private paired quote repository unavailable.');assertOwned();s.guard();};
  check();
  if(transition){
   const {capture,wire}=rowFor(transition.row,s);
   await verifyRetainedPairedLaunchWire({capture,wire});check();
  }
  await ensureReady();check();
  const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client);}catch(error){poison();throw error;}check();};
  const durable=async()=>{
   const settings=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];
   if(settings?.sync!=='on'||settings.fsync!=='on'||settings.full!=='on'){poison();throw Error('Durable paired quote storage required.');}
  };
  const clock=async()=>{
   const n=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);
   assert(Number.isSafeInteger(n)&&n>0,'Paired quote SQL clock required.');return n;
  };
  const entityKey=pairedLaunchQuoteEntityKey(s.binding,s.mint),alias=walletAlias(s);
  const read=async()=>rowFor((await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchPairedQuotes' AND entity_key=$1",[entityKey])).rows[0]?.payload??null,s);
  const currentRegistry=async()=>{
   const registry=(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload,g=registry?.binding?.generation;
   assert(g&&same(s.binding,{generationId:g.generationId,generationIdentityDigest:registry.binding.generationIdentityDigest,genesisHash:g.genesisHash,
    programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,
    runtimeReleaseDigest:registry.activeRuntimeReleaseDigest}),'Paired launch generation or release differs.');
  };
  try{
   await isolated();await query(transition?'BEGIN':'BEGIN READ ONLY');began=true;await durable();
   if(transition)await query('SELECT pg_catalog.pg_advisory_xact_lock(8249814351::bigint)');
   await query('SELECT pg_advisory_xact_lock_shared(81730421)');
   await currentRegistry();
   let row=await read();
   if(!row&&s.quoteId===null){
    const conflict=await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=$1",[alias]);
    assert(!conflict.rows.length,'Existing wallet preparation or retirement blocks a paired quote.');
   }
   let databaseNow=await clock();check();
   if(transition&&!row){
    const original=receipts.get(transition.receipt);
    assert(original?.repository===repository&&same(original.scope,s)&&original.snapshot.row===null&&s.quoteId===null,'Original missing-read receipt required.');
    row=rowFor(transition.row,s);assert(row&&row.id===original.snapshot.candidateId);
    const created=Date.parse(row.createdAt),expires=Date.parse(row.expiresAt),observed=row.blockTime*1000,age=databaseNow-observed;
    assert(created===original.snapshot.databaseNow&&databaseNow>=created&&databaseNow+60000<expires&&age>=0&&age<=row.policy.maxObservationAgeMs,
     'Paired quote expired or observation freshness exceeded under lock.');
    const inserted=await query(insertSQL,[entityKey,JSON.stringify(row),s.mint,s.preparationId,s.payer,row.metadataStatementHash,alias,
     created,expires,observed,row.policy.maxObservationAgeMs]);
    assert(inserted.rowCount===1&&inserted.rows[0].entity_key===entityKey,'Paired quote freshness, metadata or wallet eligibility changed at insertion.');
   }
   check();await durable();await isolated();committing=true;
   const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Paired quote commit acknowledgement unavailable.');began=false;
   await isolated();
   if(transition){
    const committed=await read();
    assert(same(committed,row),'Full paired quote committed readback differs.');
    row=committed;
   }
   check();
   if(row){
    // Replay outside both transaction locks. A mismatch after COMMIT must
    // poison the owner and fail closed before a receipt can escape.
    await verifyRetainedPairedLaunchWire({capture:row.capture,wire:row.wire});check();
    await isolated();await currentRegistry();check();
    const latest=await clock();check();
    assert(latest>=databaseNow,'Paired quote SQL clock regressed during replay.');
    databaseNow=latest;
   }
   const snapshot={row:clone(row),databaseNow,candidateId:!row&&!transition&&s.quoteId===null?'launch_paired_'+databaseNow+'_'+randomBytes(8).toString('hex'):null};
   const receipt=Object.freeze({});receipts.set(receipt,{repository,scope:s,snapshot});return {receipt};
  }catch(error){
   const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'paired-launch-quote-finalizer'});};
   if(committing)uncertain();
   if(began){try{if((await client.query('ROLLBACK')).command!=='ROLLBACK')uncertain();}catch{uncertain();}}
   throw error;
  }finally{client.release();}
 }
 repository=Object.freeze({
  read:value=>run(()=>transaction(scopeOf(value,repository))),
  issue:(value,ticket)=>run(()=>{
   const transition=consumePairedLaunchQuoteTransition(ticket,repository);
   return transaction(scopeOf(value,repository),transition);
  }),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}
 });
 return repository;
}
