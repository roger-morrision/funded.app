// Private table only: created by the actual application PG factory, never a
// public ledger bucket. No pool or SQL capability escapes this closure.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {processLifecycle} from '../process-lifecycle.mjs';
import {requirePairedJournalMutation} from '../paired-claim-journal.mjs';

export function pairedUnsealedInventoryClear(inventory){
 return inventory?.aliased===false&&inventory.sealed===false&&inventory.archived===false
  &&inventory.reserved===false&&inventory.reservationAlias===false;
}
function decode(record){
 if(!record)return null;
 const row=record.payload;
 assert(row&&row.generationId===record.generation_id&&row.intentId===record.intent_id&&row.intentHash===record.intent_hash&&row.resourceKey===record.resource_key
  &&Number.isSafeInteger(row.revision)&&row.revision===Number(record.revision)&&row.revision>0,'Private paired journal columns/payload differ.');
 return row;
}
function preserve(prior,next){
 if(!prior)return;
 for(const key of ['version','generationId','intentId','intentHash','resourceKey','intent','createdAt'])assert(isDeepStrictEqual(prior[key],next[key]),'Paired original identity cannot change.');
 for(const [name,before]of Object.entries(prior.phases||{})){
  const after=next.phases?.[name];assert(after,'Paired phase cannot be deleted.');
  for(const key of ['before','beforeHash','messageHash','costQuote','walletApproval','custody','signing','original','proof','unsignedExpiry','failure'])
   if(before[key]!==undefined)assert(isDeepStrictEqual(before[key],after[key]),'Paired original/signature/proof history cannot be replaced.');
  if(before.transport){
   assert(after.transport,'Paired transport reservation cannot be deleted.');
   const {status,...identity}=before.transport,{status:afterStatus,...afterIdentity}=after.transport;
   assert(isDeepStrictEqual(identity,afterIdentity),'Paired transport identity cannot change.');
   assert(afterStatus===status||status==='reserved'&&['submitted','uncertain'].includes(afterStatus),'Paired transport reservation cannot reopen.');
  }
 }
 if(prior.plan!==undefined)assert(isDeepStrictEqual(prior.plan,next.plan),'Paired X entitlement cannot change.');
 if(['paid','failed','expired'].includes(prior.status))assert.equal(next.status,prior.status,'Closed paired intent cannot reopen.');
}

export function createPairedClaimRepository({pool,ensureReady,assertOwned,assertIsolation,onPoison,lifecycle=processLifecycle}){
 assert(pool&&typeof ensureReady==='function'&&typeof assertOwned==='function'&&typeof assertIsolation==='function'&&typeof onPoison==='function','Factory-owned paired SQL isolation checker required.');
 let poisoned=false,stopped=false;const active=new Set();
 const check=()=>{assert(!poisoned,'Paired PostgreSQL ownership is uncertain; reopen the actual store.');assertOwned();};
 const poison=()=>{poisoned=true;onPoison();};
 const run=work=>{if(stopped)return Promise.reject(Error('Paired PostgreSQL admission is stopped.'));const pending=lifecycle.runOperation('paired-claim-postgres',work);active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 async function transaction(scope,mutator){
  if(mutator)requirePairedJournalMutation(mutator);
  check();await ensureReady();check();const client=await pool.connect();let began=false,finalizing=false;
  const query=async(...args)=>{try{return await client.query(...args);}catch(error){poison();throw error;}};
  const isolated=async()=>{try{await assertIsolation(client,{archiveOnly:false});}catch(error){poison();throw error;}};
  const durability=async()=>{
   const settings=(await query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];
   if(settings?.sync!=='on'||settings.fsync!=='on'||settings.full!=='on'){poison();throw Error('Paired transaction requires synchronous_commit, fsync and full_page_writes ON.');}
  };
  try{
   await isolated();await query(mutator?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');began=true;
   await durability();
   if(mutator){
    // Order: preparation archive -> custody payer -> paired authority ->
    // paired resource -> row. submit-wallet holds only the archive lock,
    // releases it before any eligibility reads, and never waits for paired
    // state while holding it. A first seal locks archive then paired row.
    // Other paired mutations take only the suffix.
    if(scope.expiry){
     await query('SELECT pg_catalog.pg_advisory_xact_lock(8249814351::bigint)');
     await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['custody-payer:'+scope.expiry.genesisHash+':'+scope.authority]);
    }
    await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['paired-authority:'+scope.authority]);
    await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['paired-resource:'+scope.resourceKey]);
    if(scope.setupResourceKey)await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[scope.setupResourceKey]);
   }
   const columns='SELECT generation_id,intent_id,resource_key,intent_hash,revision,payload FROM funded_private.paired_claim_journal';
   const records=mutator||scope.authority?await query(columns+" WHERE payload#>>'{intent,authority}'=$1"+(mutator?' FOR UPDATE':''),[scope.authority])
    :scope.receiptPage?await query(columns+` WHERE generation_id=$1 AND payload#>>'{intent,wallet}'=$2
      AND (payload#>>'{intent,kind}'<>'x' OR payload#>>'{intent,xUserId}'=$3)
      AND intent_id COLLATE "C">$4 AND payload->>'status' NOT IN ('failed','expired')
      AND ((payload#>>'{intent,kind}'='x' AND payload#>'{phases,funding,proof}' IS NOT NULL)
        OR (payload->>'status'<>'paid' AND payload#>'{phases,funding,proof}' IS NULL
          AND (payload#>'{phases,funding,original}' IS NOT NULL
            OR (payload#>'{phases,funding,signing}' IS NOT NULL AND payload#>'{phases,funding,walletApproval}' IS NOT NULL))))
      ORDER BY intent_id COLLATE "C" LIMIT 11`,[scope.generationId,scope.wallet,scope.xUserId,scope.cursor||''])
    :scope.list?await query(columns+" WHERE generation_id=$1 AND payload#>>'{intent,wallet}'=$2",[scope.generationId,scope.wallet])
    :await query(columns+' WHERE generation_id=$1 AND intent_id=$2',[scope.generationId,scope.intentId]);
   const rows=records.rows.map(decode),prior=rows.find(row=>row.generationId===scope.generationId&&row.intentId===scope.intentId)||null;
   let output;
   if(!mutator)output=scope.list||scope.receiptPage?rows:prior;
   else{
    let unsignedUnbound=false;
    if(scope.expiry?.archiveState==='unsealed'&&scope.expiry.preparationId===null){
     // This is a second inventory read AFTER taking all writer locks. A
     // signer invocation (including an uncertain one) always belongs to
     // a retained reservation. Reject the entire row, even if unsigned.
     const {walletAlias,genesisHash,messageHash}=scope.expiry;
     const found=await query(`SELECT
      EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyPreparationAliases' AND entity_key=$1) AS aliased,
      EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyPreparations' AND
       (payload->>'pairedIntentId'=$2 OR payload#>>'{request,intentHash}'=$2 OR payload->>'messageHash'=$3)) AS sealed,
      EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials' AND payload->>'messageHash'=$3) AS archived,
      EXISTS(SELECT 1 FROM funded_private.custody_reservations WHERE genesis_hash=$4 AND authority=$5 AND
       (message_hash=$3 OR payload#>>'{request,intentHash}'=$2)) AS reserved,
      EXISTS(SELECT 1 FROM funded_private.custody_reservation_aliases WHERE genesis_hash=$4 AND authority=$5 AND
       (payload->>'intentHash'=$2 OR payload->>'intentId'=$2)) AS "reservationAlias"`,
      [walletAlias,scope.intentId,messageHash,genesisHash,scope.authority]);
     unsignedUnbound=pairedUnsealedInventoryClear(found.rows[0]);
    }else if(scope.expiry?.archiveState==='sealed'){
     const {preparationId,genesisHash,messageHash}=scope.expiry;
     const found=await query(`SELECT p.payload,
      EXISTS(SELECT 1 FROM funded_private.sealed_entities WHERE bucket='custodyWalletPartials' AND entity_key LIKE $1||':%') AS archived,
      EXISTS(SELECT 1 FROM funded_private.custody_reservations WHERE genesis_hash=$2 AND authority=$3 AND
       (message_hash=$4 OR payload#>>'{request,intentHash}'=$5)) AS reserved
      FROM funded_private.sealed_entities p WHERE p.bucket='custodyPreparations' AND p.entity_key=$1`,
      [preparationId,genesisHash,scope.authority,messageHash,scope.intentId]);
     const sealed=found.rows[0];
     unsignedUnbound=sealed?.archived===false&&sealed.reserved===false&&sealed.payload.preparationId===preparationId
      &&sealed.payload.messageHash===messageHash&&sealed.payload.pairedIntentId===scope.intentId
      &&isDeepStrictEqual(sealed.payload.request.adapter.input,{intent:prior.intent,phase:'funding',before:prior.phases.funding.before});
    }
    const result=mutator({row:structuredClone(prior),rows:structuredClone(rows),unsignedUnbound});
    assert(result&&!result.then&&result.row,'A synchronous owned paired transition is required.');
    const next=result.row;
    assert(next.generationId===scope.generationId&&next.intentId===scope.intentId&&next.resourceKey===scope.resourceKey&&next.intentHash===next.intentId,'Paired transition changed its locked scope.');
    if(!isDeepStrictEqual(next,prior)){
     preserve(prior,next);assert.equal(next.revision,(prior?.revision||0)+1,'Paired revision must advance once.');
     const params=[next.generationId,next.intentId,next.resourceKey,next.intentHash,next.revision,JSON.stringify(next)];
     const changed=prior?await query('UPDATE funded_private.paired_claim_journal SET resource_key=$3,intent_hash=$4,revision=$5,payload=$6::jsonb WHERE generation_id=$1 AND intent_id=$2 AND revision=$7',[...params,prior.revision])
      :await query('INSERT INTO funded_private.paired_claim_journal(generation_id,intent_id,resource_key,intent_hash,revision,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb)',params);
     assert.equal(changed.rowCount,1,'Concurrent paired revision changed.');
    }
    output=result.result??next;
   }
   check();await durability();await isolated();finalizing=true;const ack=await query('COMMIT');assert.equal(ack.command,'COMMIT','Paired commit acknowledgement unconfirmed.');began=false;
   return structuredClone(output);
  }catch(error){
   if(finalizing)poison();
   if(began){try{const ack=await client.query('ROLLBACK');if(ack.command!=='ROLLBACK')poison();}catch{poison();}}
   throw error;
  }finally{client.release();}
 }
 return Object.freeze({read:scope=>run(()=>transaction(scope)),list:scope=>run(()=>transaction({...scope,list:true})),
  receiptPage:({generationId,wallet,xUserId,cursor})=>run(()=>transaction({generationId,wallet,xUserId,cursor,receiptPage:true})),
  transact:(scope,mutator)=>run(()=>transaction(scope,mutator)),stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);},invalidate:poison,check(){check();assert(!stopped,'Paired PostgreSQL admission is stopped.');}});
}
