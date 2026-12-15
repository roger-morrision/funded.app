// Actual private factory storage. Only fixed producer transition proofs write.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {trackProcessOperation,processLifecycle} from '../process-lifecycle.mjs';
import {requireCustodyPreparationMutation} from '../custody-preparation-producer.mjs';
import {requireCustodyPairedWalletMutation} from '../custody-paired-wallet-preparation.mjs';
import {readLockedCustodyMetadata} from './custody-reservations.mjs';
import {requireStandardVaultCapacity} from '../custody-reservation-journal.mjs';
import {requireLaunchWalletMutation} from '../custody-launch-wallet.mjs';
import {custodyHash} from '../custody-native-costs.mjs';
import {pairedLaunchQuoteEntityKey} from './paired-launch-quotes.mjs';
function mutationKind(work){
 try{return requireCustodyPreparationMutation(work);}catch{}
 try{return requireCustodyPairedWalletMutation(work);}catch{}
 return requireLaunchWalletMutation(work);
}
// Only called for a new paid send after the producer and vault capacity checks.
// The transition's databaseNow predates the payer lock. Use the immutable
// consent itself and a fresh SQL clock at insertion, never a caller deadline.
async function insertPromotionMarker(query,row){
 const {preparationId,consentId,maximumAuthorityDebitLamports,...marker}=row;
 const {walletPreparationId,binding,mint,messageHash,wireHash,signature}=marker;
 const kind='promotion-v3-launch-consent';
 assert(marker.version===1&&/^[a-f0-9]{64}$/.test(walletPreparationId)&&/^[1-9]\d*$/.test(maximumAuthorityDebitLamports)
  &&same(marker,{version:1,kind:'promotion-v3-launch-send',walletPreparationId,binding,mint,messageHash,wireHash,signature})
  &&preparationId===custodyHash(marker)&&consentId===custodyHash({kind,walletPreparationId}),'Promotion marker identity differs.');
 const consent=(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[consentId])).rows[0]?.payload;
 assert(consent?.version===1&&consent.kind===kind&&consent.preparationId===consentId&&consent.walletPreparationId===walletPreparationId
  &&same(consent.binding,binding)&&consent.mint===mint&&consent.messageHash===messageHash&&consent.wireHash===wireHash&&consent.signature===signature
  &&Number.isSafeInteger(consent.reviewExpiresAt)&&consent.reviewExpiresAt===consent.reviewFacts?.reviewExpiresAt,'Retained promotion consent differs.');
 const inserted=await query(`INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload)
  SELECT 'custodyPreparations',$1,$2::jsonb FROM funded_private.sealed_entities
  WHERE bucket='custodyPreparations' AND entity_key=$3 AND payload=$4::jsonb
   AND extract(epoch FROM clock_timestamp())*1000 < (payload->>'reviewExpiresAt')::bigint`,
  [preparationId,JSON.stringify(row),consentId,JSON.stringify(consent)]);
 assert.equal(inserted.rowCount,1,'Promotion consent expired or changed before marker insertion.');
}
const receipts=new WeakMap(),clone=value=>structuredClone(value);
const fixedPreview=row=>['community-approval-v1','community-open-v1','community-delivery-v1','community-close-v1','developer-release-v1','reward-vault','pump-curve-sol-collection','v3-settlement-sol','v3-mint-automation','v3-reward-funding-sol','v3-direct-disbursement-sol'].includes(row?.kind);
export function requireCustodyPreparationCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual private preparation commit/readback required.');return clone(saved.snapshot);}
function scopeOf(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact private preparation scope required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).every(k=>['preparationId','aliasKeys'].includes(k)&&d[k].enumerable&&'value' in d[k]),'Exact private preparation scope fields required.');
 const preparationId=d.preparationId?.value,aliasKeys=d.aliasKeys?.value??[];
 assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId)&&Array.isArray(aliasKeys)&&aliasKeys.length<=16&&aliasKeys.every(k=>typeof k==='string'&&k.length>0&&k.length<=1024),'Bounded private preparation identity required.');
 return{preparationId,aliasKeys:[...new Set(aliasKeys)].sort()};
}
export function createCustodyPreparationRepository({pool,ensureReady,assertOwned,assertArchiveOwned,assertIsolation,onPoison}){
 assert(pool&&[ensureReady,assertOwned,assertArchiveOwned,assertIsolation,onPoison].every(value=>typeof value==='function'),'Actual private preparation repository factory required.');
 let poisoned=false,stopped=false,repository;const active=new Set(),poison=()=>{poisoned=true;onPoison();};
 const check=archive=>{if(archive)assertArchiveOwned();else{assert(!poisoned&&!stopped,'Private preparation ownership unavailable.');assertOwned();}};
 const run=(work,archive)=>{const operation=trackProcessOperation('custody-preparation-postgres',async()=>{check(archive);return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 async function transaction(value,work){
  const kind=work?mutationKind(work):null,archive=kind==='wallet-archive',scope=scopeOf(value);check(archive);await ensureReady();check(archive);
  const client=await pool.connect();let began=false,committing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client,{archiveOnly:archive});}catch(error){poison();throw error;}};
  async function snapshot(){
   const aliases=scope.aliasKeys.length?(await query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=ANY($1::text[]) ORDER BY entity_key",[scope.aliasKeys])).rows:[];
   const ids=new Set(aliases.map(r=>r.payload.preparationId));assert(ids.size<=1,'Preparation economic aliases disagree.');
   let preparationId=ids.size?[...ids][0]:scope.preparationId;assert(typeof preparationId==='string'&&/^[a-f0-9]{64}$/.test(preparationId));
   const stored=async id=>(await query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND entity_key=$1",[id])).rows[0]?.payload||null;
   let row=await stored(preparationId);
   if(row)assert.equal(row.preparationId,preparationId,'Stored preparation identity differs.');else assert(!aliases.length,'Preparation alias has no retained original.');
   // Sealed aliases are INSERT-only. A lookup by original ID always returns
   // that wire. Only an allocation lookup follows its latest unsigned preview.
   if(aliases.length&&fixedPreview(row)){
    const prefix='current-preview:'+preparationId+':';
    const next=(await query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key BETWEEN $1 AND $2 ORDER BY entity_key DESC LIMIT 1",[prefix+'0'.repeat(16),prefix+'9'.repeat(16)])).rows[0];
    if(next){
     const current=await stored(next.payload.preparationId);
     assert(current?.preparationId===next.payload.preparationId&&current.previewRoot===preparationId&&current.kind===row.kind&&same(current.binding,row.binding)
      &&same(current.inputs,row.inputs)&&same(current.walletSigners,row.walletSigners)&&current.request.intentHash===row.request.intentHash
      &&next.entity_key===prefix+String(current.request.adapter.input.lastValidBlockHeight).padStart(16,'0'));
     row=current;preparationId=row.preparationId;
    }
   }
   const partials=(await query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials' AND entity_key LIKE $1 ORDER BY entity_key",[preparationId+':%'])).rows.map(r=>r.payload);
   const status=fixedPreview(row)?(await query(`SELECT
     EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=$1) AS superseded,
     EXISTS(SELECT 1 FROM funded_private.custody_reservations WHERE genesis_hash=$2 AND authority=$3
      AND (message_hash=$4 OR payload#>>'{request,intentHash}'=$5)) AS reserved`,
     ['superseded-preview:'+row.messageHash,row.binding.genesisHash,row.binding.authority,row.messageHash,row.request.intentHash])).rows[0]:{};
   return{row,aliases:aliases.map(r=>({key:r.entity_key,...r.payload})),partials,preparationId,...status};
  }
  const insert=(bucket,key,payload)=>query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,key,JSON.stringify(payload)]);
  try{
   check(archive);await isolated();check(archive);await query(work?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;
   const settings=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];assert(settings?.sync==='on'&&settings.fsync==='on'&&settings.full==='on','Durable private preparations required.');
   if(work)await query('SELECT pg_catalog.pg_advisory_xact_lock(8249814351::bigint)');
   const before=await snapshot();let expected;
   if(work){
    const databaseNow=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms),output=await work({...clone(before),databaseNow});
    assert(output&&Object.getPrototypeOf(output)===Object.prototype&&Object.keys(output).every(k=>['row','partial'].includes(k)||(kind==='standard-send'&&k==='capacity')),'Exact private preparation transition result required.');
    if(kind==='preview-refresh'){
     const prior=before.row,row=output.row;
     assert(fixedPreview(prior)&&before.superseded===false&&before.aliases.length===scope.aliasKeys.length&&before.aliases.length>0);
     if(row.preparationId===before.preparationId)assert(same(row,prior));
     else{
      assert(!before.partials.length&&before.reserved===false&&row.previewRoot===before.aliases[0].preparationId&&row.preparationId===scope.preparationId&&row.kind===prior.kind&&same(row.binding,prior.binding)
       &&same(row.inputs,prior.inputs)&&same(row.walletSigners,prior.walletSigners)&&row.request.intentHash===prior.request.intentHash
       &&row.messageHash!==prior.messageHash&&row.request.adapter.input.lastValidBlockHeight>prior.request.adapter.input.lastValidBlockHeight);
      const {genesisHash,authority}=prior.binding;
      await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+genesisHash+':'+authority]);
      const reserved=await query("SELECT 1 FROM funded_private.custody_reservations WHERE genesis_hash=$1 AND authority=$2 AND (message_hash=$3 OR payload#>>'{request,intentHash}'=$4) LIMIT 1",[genesisHash,authority,prior.messageHash,prior.request.intentHash]);
      assert(!reserved.rows.length,'A retained custody reservation cannot refresh.');
      await insert('custodyPreparations',row.preparationId,row);
      const key='current-preview:'+row.previewRoot+':'+String(row.request.adapter.input.lastValidBlockHeight).padStart(16,'0');
      await insert('custodyPreparationAliases','superseded-preview:'+prior.messageHash,{preparationId:row.preparationId,previousPreparationId:prior.preparationId});
      await insert('custodyPreparationAliases',key,{preparationId:row.preparationId,previousPreparationId:prior.preparationId});
     }
    }else if(kind==='prepare'||kind==='standard-send'||kind==='standard-expiry'){
     const row=output.row;assert(row&&row.preparationId===before.preparationId,'Fixed preparation transition identity differs.');
     if(before.row)assert(same(row,before.row),'Retained preparation cannot change.');else{
      if(kind==='prepare'&&(row.kind==='protected-v3-launch-wallet'||row.kind==='standard-v3-cancelled-unprepared')){
       // The paired issuer checks this wallet's alias under the same 8249814351
       // lock. A retained quote, even expired, also blocks a cancellation that
       // would release the ticker without a paired retirement proof.
       const mint=row.kind==='protected-v3-launch-wallet'?row.request.mint:row.mint;
       const key=pairedLaunchQuoteEntityKey(row.binding,mint);
       const retained=await query("SELECT 1 FROM funded_private.sealed_entities WHERE bucket='launchPairedQuotes' AND entity_key=$1",[key]);
       assert(!retained.rows.length,'An original paired launch quote already owns this mint.');
      }
      if(kind==='standard-expiry'){
       assert(row.kind==='standard-v3-expired-unsigned'&&/^[a-f0-9]{64}$/.test(row.walletPreparationId));
       const archived=await query("SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials' AND entity_key LIKE $1 LIMIT 1",[row.walletPreparationId+':%']);
       assert(!archived.rows.length,'A signed Standard launch cannot expire as unsigned.');
      }
      if(kind==='standard-send'){
       const {genesisHash,authority}=row.binding;
       await query('SELECT pg_advisory_xact_lock_shared(81730421)');
       await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+genesisHash+':'+authority]);
       const metadata=await readLockedCustodyMetadata(query,row.binding,[authority]);
       const generationState=(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload;
       requireStandardVaultCapacity(output.capacity,{row,metadata,generationState});
      }
      if(kind==='prepare'&&row.request?.family==='paired'){
       // A live native check can precede a competing unsigned expiry.
       // Recheck under the same archive lock, before either INSERT.
       const claim=(await query('SELECT payload FROM funded_private.paired_claim_journal WHERE generation_id=$1 AND intent_id=$2 FOR SHARE',
        [row.binding.generationId,row.pairedIntentId])).rows[0]?.payload;
       const funding=claim?.phases?.funding;
       assert(claim?.status==='prepared'&&claim.revision===1&&claim.intentId===row.request.intentHash
        &&funding?.messageHash===row.messageHash&&same(Object.keys(funding).sort(),['before','beforeHash','messageHash'])
        &&same(row.request.adapter.input,{intent:claim.intent,phase:'funding',before:funding.before}),
        'First wallet seal requires its original open paired intent.');
      }
      if(kind==='standard-send'&&row.kind==='promotion-v3-launch-send')await insertPromotionMarker(query,row);
      else await insert('custodyPreparations',before.preparationId,row);
     }
     for(const key of scope.aliasKeys)if(!before.aliases.some(a=>a.key===key))await insert('custodyPreparationAliases',key,{preparationId:before.preparationId});
    }else{
     assert(kind==='wallet-archive'&&before.row&&same(output.row,before.row)&&output.partial,'Exact retained preparation wallet archive required.');
     const partial=output.partial;assert(partial.preparationId===before.preparationId&&typeof partial.publicKey==='string','Wallet partial identity differs.');
     const prior=before.partials.find(p=>p.publicKey===partial.publicKey);if(prior)assert(same(prior,partial),'Retained wallet partial cannot change.');else await insert('custodyWalletPartials',before.preparationId+':'+partial.publicKey,partial);
    }
    expected=await snapshot();
   }else expected=before;
   check(archive);await isolated();check(archive);committing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Preparation COMMIT acknowledgement unavailable.');began=false;
   check(archive);await isolated();check(archive);const readback=work?await snapshot():expected;
   assert(same(readback.row,expected.row)&&same(readback.aliases,expected.aliases)&&readback.preparationId===expected.preparationId&&expected.partials.every(partial=>readback.partials.some(retained=>same(retained,partial))),'Private preparation committed readback differs.');
   const receipt=Object.freeze({});receipts.set(receipt,{repository,snapshot:readback});return{...clone(readback),receipt};
  }catch(error){
   const uncertain=()=>{poison();processLifecycle.recordFailure({group:'operation',name:'custody-preparation-finalizer'});};
   if(committing)uncertain();if(began){try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')uncertain();}catch{uncertain();}}throw error;
  }finally{client.release();}
 }
 repository=Object.freeze({read:value=>run(()=>transaction(value),false),transact(value,work){let kind;try{kind=mutationKind(work);}catch(error){return Promise.reject(error);}return run(()=>transaction(value,work),kind==='wallet-archive');},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
