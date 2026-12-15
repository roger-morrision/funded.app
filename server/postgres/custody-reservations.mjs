// Factory-private authoritative custody table; no pool/SQL/public mutator API.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {processLifecycle} from '../process-lifecycle.mjs';
import {requireCustodyJournalMutation,requireCustodyJournalInspection} from '../custody-reservation-journal.mjs';

const receipts=new WeakMap();
export function requireCustodyRepositoryCommit(receipt,repository){const saved=receipts.get(receipt);assert(saved?.repository===repository,'Actual custody commit/readback receipt required.');return structuredClone(saved.row);}
// The send marker and its vault earmark commit in the same row. A committed
// reservation for this exact native launch replaces the earmark atomically.
// Call only after locking all affected payers, before the next mutation.
export async function readLockedCustodyMetadata(query,scope,payerKeys){
    const metadata=(await query("SELECT reservation_id,authority,family,maximum_authority_debit::text,reserved_at_ms,terminal_slot,terminal_at_ms,payload#>>'{request,resourceKey}' AS resource_key,payload#>>'{quote,policy,resourceMode}' AS resource_mode,payload#>'{quote,payerLiabilities}' AS payer_liabilities,payload#>'{quote,policy,communityMintBudget}' AS community_mint_budget,payload#>>'{request,sources,0,mint}' AS mint,payload#>>'{request,phase}' AS phase,payload#>>'{terminal,actualAuthorityDebitLamports}' AS actual_authority_debit,payload->'signerInvocations' AS signer_invocations,payload#>'{quote,policy,agencyPriceBudget}' AS agency_price_budget FROM funded_private.custody_reservations WHERE genesis_hash=$1 AND (authority=$2 OR payload#>>'{quote,policy,agencyPriceBudget,priceSigner}'=ANY($3::text[]) OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(payload#>'{quote,payerLiabilities}','[]'::jsonb)) AS p WHERE p->>'payer'=ANY($3::text[])) OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(payload->'signerInvocations','[]'::jsonb)) AS i WHERE i->>'publicKey'=ANY($3::text[])))",[scope.genesisHash,scope.authority,payerKeys])).rows.map(r=>({reservationId:r.reservation_id,authority:r.authority,agencyPriceBudget:r.agency_price_budget,signerInvocations:r.signer_invocations||[],family:r.family,mint:r.mint,phase:r.phase,communityMintBudget:r.community_mint_budget,actualAuthorityDebitLamports:r.actual_authority_debit,maximumAuthorityDebitLamports:r.maximum_authority_debit,payerLiabilities:r.payer_liabilities||undefined,reservedAt:Number(r.reserved_at_ms),terminalSlot:r.terminal_slot===null?null:Number(r.terminal_slot),terminalAt:r.terminal_at_ms===null?null:Number(r.terminal_at_ms),resourceKey:r.resource_key,resourceMode:r.resource_mode||'exclusive'}));
 const holds=(await query(`SELECT h.payload FROM funded_private.sealed_entities h
  WHERE h.bucket='custodyPreparations' AND h.payload->>'kind' IN ('standard-v3-launch-send','promotion-v3-launch-send')
   AND h.payload#>>'{binding,genesisHash}'=$1 AND h.payload#>>'{binding,authority}'=ANY($2::text[])
   AND NOT EXISTS (SELECT 1 FROM funded_private.custody_reservations r
    WHERE r.genesis_hash=$1 AND r.authority=h.payload#>>'{binding,authority}'
     AND r.payload#>>'{request,adapter,kind}'='reward-vault-v1'
     AND r.payload#>>'{request,sources,0,kind}'='protected-v3-launch-setup'
     AND ((h.payload->>'kind'='standard-v3-launch-send' AND r.payload#>>'{quote,nativeSource,setup,standardAgency}'='true')
      OR (h.payload->>'kind'='promotion-v3-launch-send' AND r.payload#>>'{quote,nativeSource,setup,promotionAgency}'='true'))
     AND r.payload#>>'{quote,nativeSource,setup,mint}'=h.payload->>'mint'
     AND r.payload#>>'{quote,nativeSource,setup,native,signature}'=h.payload->>'signature'
     AND r.payload#>'{quote,nativeSource,setup,binding}'=h.payload->'binding')
   AND NOT EXISTS (SELECT 1 FROM funded_private.sealed_entities f
    WHERE f.bucket='custodyPreparations' AND f.payload->>'kind'=CASE h.payload->>'kind'
      WHEN 'promotion-v3-launch-send' THEN 'promotion-v3-launch-failed' ELSE 'standard-v3-launch-failed' END
     AND f.payload->>'sendId'=h.payload->>'preparationId' AND f.payload->>'signature'=h.payload->>'signature'
     AND f.payload->>'wireHash'=h.payload->>'wireHash' AND f.payload->'binding'=h.payload->'binding')`,[scope.genesisHash,payerKeys])).rows;
 for(const {payload:h} of holds){
  assert(['standard-v3-launch-send','promotion-v3-launch-send'].includes(h.kind),'Unknown retained launch hold family.');
  assert(/^[1-9]\d*$/.test(h.maximumAuthorityDebitLamports),'Retained Standard vault capacity missing.');
  const promotion=h.kind==='promotion-v3-launch-send';
  metadata.push({reservationId:(promotion?'promotion-hold:':'standard-hold:')+h.preparationId,authority:h.binding.authority,maximumAuthorityDebitLamports:h.maximumAuthorityDebitLamports,
   terminalSlot:null,family:promotion?'promotion-launch':'standard-launch',phase:'launch-hold',launchHold:h,signerInvocations:[]});
 }
 return metadata;
}
function decode(record){
 if(!record)return null;const row=record.payload;
 assert(row?.version===1&&row.reservationId===record.reservation_id&&row.request?.genesisHash===record.genesis_hash&&row.request.authority===record.authority&&row.request.generationId===record.generation_id&&row.request.family===record.family&&row.messageHash===record.message_hash&&row.maximumAuthorityDebitLamports===String(record.maximum_authority_debit)&&row.revision===Number(record.revision),'Custody row/native columns differ.');return row;
}
function preserve(before,after){
 if(!before)return;
 for(const key of ['version','reservationId','request','requestHash','economicHash','messageHash','messageBase64','requiredSigners','walletContributions','quote','maximumAuthorityDebitLamports','reservedAt','signing'])assert(same(before[key],after[key]),'Custody reservation/original cannot change.');
 for(const key of ['original','terminal','fundingEvent'])if(before[key]!==undefined)assert(same(before[key],after[key]),'Custody retained original/native proof cannot change.');
 for(const key of ['signerInvocations','contributions'])assert((before[key]||[]).every((a,n)=>same(a,(after[key]||[])[n])),'Custody signer invocation/contribution cannot disappear/change.');
 assert(Array.isArray(after.aliases)&&before.aliases.every((a,n)=>same(a,after.aliases[n])),'Custody aliases cannot disappear/change.');
 if(before.transport){const{status,...id}=before.transport,{status:next,...nextId}=after.transport||{};assert(same(id,nextId)&&(status===next||status==='reserved'&&['submitted','uncertain'].includes(next)),'Custody transport cannot reopen/change.');}
}
export function createCustodyReservationRepository({pool,ensureReady,assertOwned,onPoison,assertIsolation,assertArchiveOwned=assertOwned,lifecycle=processLifecycle}){
 assert(pool&&typeof ensureReady==='function'&&typeof assertOwned==='function'&&typeof onPoison==='function'&&typeof assertIsolation==='function','Factory-owned SQL isolation checker required.');
 let poisoned=false,stopped=false;const active=new Set();let repository;
 const poison=()=>{poisoned=true;onPoison();};
 const check=archive=>{if(archive)assertArchiveOwned();else{assert(!poisoned,'Custody ownership uncertain; reopen actual store.');assertOwned();assert(!stopped,'Custody admission stopped.');}};
 const run=(work,archive=false)=>{try{check(archive);}catch(e){return Promise.reject(e);}const p=lifecycle.runOperation(archive?'custody-late-archive':'custody-postgres',work);active.add(p);void p.then(()=>active.delete(p),()=>active.delete(p));return p;};
 async function transaction(scope,work,inspection=false){
  const kind=work?(inspection?requireCustodyJournalInspection(work):requireCustodyJournalMutation(work)):null,archive=kind==='archive';check(archive);await ensureReady();check(archive);
  const client=await pool.connect();let began=false,finalizing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(e){poison();throw e;}};
  const isolated=async()=>{try{await assertIsolation(client,{archiveOnly:archive});}catch(error){poison();throw error;}};
  const durable=async()=>{const s=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];if(s?.sync!=='on'||s.fsync!=='on'||s.full!=='on'){poison();throw Error('Custody requires synchronous_commit/fsync/full_page_writes ON.');}};
  const columns='SELECT reservation_id,genesis_hash,authority,generation_id,family,message_hash,maximum_authority_debit::text,reserved_at_ms,terminal_slot,terminal_at_ms,revision,payload FROM funded_private.custody_reservations';
  async function readRow(){
   const keys=scope.aliasKeys||(scope.aliasKey?[scope.aliasKey]:[]),aliases=keys.length?(await query('SELECT alias_key,reservation_id,payload FROM funded_private.custody_reservation_aliases WHERE genesis_hash=$1 AND authority=$2 AND alias_key=ANY($3::text[])',[scope.genesisHash,scope.authority,keys])).rows:[];
   assert(new Set(aliases.map(a=>a.reservation_id)).size<=1,'Economic units already belong to distinct permanent custody originals.');const alias=aliases[0]||null;
   const id=alias?.reservation_id||scope.reservationId;assert(typeof id==='string');
   const record=(await query(columns+' WHERE reservation_id=$1 AND genesis_hash=$2 AND authority=$3',[id,scope.genesisHash,scope.authority])).rows[0];return{row:decode(record),alias,aliases};
  }
  try{
   // READ COMMITTED takes the row/metadata snapshots after any lock wait. A
   // repeatable-read snapshot acquired before that wait could miss new holds.
   await isolated();await query(inspection?'BEGIN READ ONLY':work?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;await durable();
   // The actual operator takes this lock exclusively and never payer locks.
   // Retain operator -> sorted payer order through inspection COMMIT.
   if(inspection)await query('SELECT pg_advisory_xact_lock_shared(81730421)');
   const payerKeys=[...new Set([scope.authority,...(scope.payerKeys||[])])].sort();
   if(work)for(const payer of payerKeys)await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+scope.genesisHash+':'+payer]);
   const {row:prior,alias,aliases}=await readRow();let expected=prior,inspectionFacts;
   if(work){
    const metadata=await readLockedCustodyMetadata(query,scope,payerKeys);
    const at=Number((await query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at')).rows[0].at);
    const generationState=inspection?(await query("SELECT payload FROM funded_private.generation_registry WHERE entity_key='active'")).rows[0]?.payload:undefined;
    const result=work({row:structuredClone(prior),alias:structuredClone(alias?.payload||null),aliases:aliases.map(a=>structuredClone(a.payload)),metadata,databaseNow:at,...(inspection?{generationState}:{})});assert(result&&!result.then&&(result.row||inspection&&kind==='launch-budget'&&result.row===prior),'Synchronous owned custody transition required.');expected=result.row;
    if(inspection){assert(same(prior,expected)&&!result.alias&&!result.aliases,'Custody source inspection cannot mutate reservations or aliases.');inspectionFacts=structuredClone(result.facts);}
    if(expected){assert(expected.request.genesisHash===scope.genesisHash&&expected.request.authority===scope.authority,'Custody locked identity changed.');preserve(prior,expected);}
    else assert(inspection&&kind==='launch-budget'&&prior===null,'Missing reservation outside read-only launch budget inspection.');
    if(archive){assert(prior&&same({...prior,revision:expected.revision,...(expected.original?{original:expected.original}:{}),...(expected.contributions?{contributions:expected.contributions}:{})},expected),'Late custody archive may only append exact original/signature contributions.');}
    if(kind==='reserve'&&!prior){
     // The producer seals this marker while holding the same authority
     // payer lock. A quote resolved just before expiry cannot race a refresh.
     const retired=await query("SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=$1",['superseded-preview:'+expected.messageHash]);
     assert(!retired.rows.length,'A superseded unsigned preview cannot be reserved.');
    }
    if(!same(expected,prior)){
     assert.equal(expected.revision,(prior?.revision||0)+1,'Custody revision must advance once.');
     const p=[expected.reservationId,scope.genesisHash,scope.authority,expected.request.generationId,expected.request.family,expected.messageHash,expected.maximumAuthorityDebitLamports,expected.reservedAt,expected.terminal?.transactionSlot??null,expected.terminal?.recordedAt??null,expected.revision,JSON.stringify(expected)];
     const changed=prior?await query('UPDATE funded_private.custody_reservations SET terminal_slot=$2,terminal_at_ms=$3,revision=$4,payload=$5::jsonb WHERE reservation_id=$1 AND revision=$6',[p[0],p[8],p[9],p[10],p[11],prior.revision]):await query('INSERT INTO funded_private.custody_reservations(reservation_id,genesis_hash,authority,generation_id,family,message_hash,maximum_authority_debit,reserved_at_ms,terminal_slot,terminal_at_ms,revision,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)',p);assert.equal(changed.rowCount,1,'Custody concurrent revision changed.');
    }
    for(const p of result.aliases||(result.alias?[result.alias]:[])){assert(kind==='reserve'&&!archive,'Only reservation may append an alias.');assert((scope.aliasKeys||[scope.aliasKey]).includes(p.aliasKey)&&p.reservationId===expected.reservationId);const existing=aliases.find(a=>a.alias_key===p.aliasKey);if(existing)assert(same(existing.payload,p),'Custody alias changed.');else await query('INSERT INTO funded_private.custody_reservation_aliases(genesis_hash,authority,alias_key,reservation_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)',[scope.genesisHash,scope.authority,p.aliasKey,p.reservationId,JSON.stringify(p)]);}
   }
   check(archive);await durable();await isolated();finalizing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Custody commit acknowledgement unknown.');began=false;
   if(inspection)return inspectionFacts;
   if(!work)return structuredClone(expected);
   // Uncached post-COMMIT readback admits only monotonic concurrent additions.
   await isolated();const readback=(await readRow()).row;assert(readback&&readback.revision>=expected.revision,'Custody committed archive readback missing.');preserve(expected,readback);
   const receipt=Object.freeze({});receipts.set(receipt,{repository,row:structuredClone(readback)});return{row:structuredClone(readback),receipt};
  }catch(e){
   const uncertain=()=>{poison();if(inspection)lifecycle.recordFailure({group:'operation',name:'custody-source-inspection-finalizer'});};
   if(finalizing)uncertain();if(began){try{const r=await client.query('ROLLBACK');if(r.command!=='ROLLBACK')uncertain();}catch{uncertain();}}throw e;
  }finally{client.release();}
 }
 repository=Object.freeze({read:scope=>run(()=>transaction(scope)),inspectSourceAdmission:(scope,work)=>{requireCustodyJournalInspection(work);return run(()=>transaction(scope,work,true));},transact:(scope,work)=>run(()=>transaction(scope,work),requireCustodyJournalMutation(work)==='archive'),check:()=>check(false),invalidate:poison,stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return repository;
}
