// App-purpose history only. No raw custody bytes or monetary writer methods.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import * as factory from '../postgres-store.mjs';
import {processLifecycle} from '../process-lifecycle.mjs';
const references=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),pub=v=>typeof v==='string'&&String(new PublicKey(v))===v;
const columns='reservation_id,genesis_hash,generation_id,authority,family,intent_id,intent_hash,phase,resource_key,message_hash,wire_hash,revision,required_signer_public_keys,contribution_signer_public_keys,original_archived,transport_state,signature,terminal_outcome,terminal_slot,funding_event';
const eventFields=['amount','kind','mint','signature','transactionSlot'];
function scopeOf(input){
 const scope=structuredClone(input);assert(scope&&Object.keys(scope).sort().join('|')==='authority|generationId|genesisHash|reservationId','Exact readonly custody history scope required.');assert(hex(scope.reservationId)&&pub(scope.authority)&&typeof scope.genesisHash==='string'&&scope.genesisHash.length<=64&&/^[a-zA-Z0-9_-]{1,96}$/.test(scope.generationId));return scope;
}
function decode(row,scope){
 if(!row)return null;const record={version:1,reservationId:row.reservation_id,genesisHash:row.genesis_hash,generationId:row.generation_id,authority:row.authority,family:row.family,intentId:row.intent_id,intentHash:row.intent_hash,phase:row.phase,resourceKey:row.resource_key,messageHash:row.message_hash,wireHash:row.wire_hash,revision:Number(row.revision),requiredSignerPublicKeys:row.required_signer_public_keys,contributionSignerPublicKeys:row.contribution_signer_public_keys,originalArchived:row.original_archived,transportState:row.transport_state,signature:row.signature,terminalOutcome:row.terminal_outcome,terminalSlot:row.terminal_slot===null?null:Number(row.terminal_slot),fundingEvent:row.funding_event,financialAdmission:false};
 for(const[k,v]of Object.entries(scope))assert.equal(record[k],v,'Readonly custody history identity differs.');assert(hex(record.messageHash)&&hex(record.intentHash)&&(record.wireHash===null||hex(record.wireHash))&&Number.isSafeInteger(record.revision)&&record.revision>0&&typeof record.originalArchived==='boolean');
 assert(Array.isArray(record.requiredSignerPublicKeys)&&record.requiredSignerPublicKeys.length>0&&record.requiredSignerPublicKeys.length<=19&&record.requiredSignerPublicKeys.every(pub)&&new Set(record.requiredSignerPublicKeys).size===record.requiredSignerPublicKeys.length);assert(Array.isArray(record.contributionSignerPublicKeys)&&new Set(record.contributionSignerPublicKeys).size===record.contributionSignerPublicKeys.length&&record.contributionSignerPublicKeys.every(p=>record.requiredSignerPublicKeys.includes(p)));
 assert([null,'reserved','submitted','uncertain'].includes(record.transportState)&&[null,'succeeded','failed'].includes(record.terminalOutcome));assert(record.terminalOutcome?Number.isSafeInteger(record.terminalSlot)&&record.terminalSlot>0:record.terminalSlot===null);
 assert(record.originalArchived===hex(record.wireHash),'Readonly archive projection is incomplete.');assert(!(record.transportState||record.terminalOutcome)||record.originalArchived,'Readonly original must precede transport or native terminal.');
 if(record.signature!==null){assert(['submitted','uncertain'].includes(record.transportState)||record.terminalOutcome,'Unsent custody signature must remain private.');assert(typeof record.signature==='string'&&bs58.decode(record.signature).length===64);}
 if(record.fundingEvent!==null){const event=record.fundingEvent;assert(record.terminalOutcome==='succeeded'&&record.signature!==null&&event&&Object.getPrototypeOf(event)===Object.prototype&&Object.keys(event).sort().join('|')===eventFields.join('|'),'Explicit finalized funding event projection required.');assert(['community','holder-reward'].includes(event.kind)&&pub(event.mint)&&typeof event.amount==='string'&&/^[1-9]\d*$/.test(event.amount)&&event.signature===record.signature&&event.transactionSlot===record.terminalSlot,'Readonly funding summary differs from native terminal.');}
 return structuredClone(record);
}
export function requireCustodyHistoryRecord(reference,{store,...pins}={}){
 const saved=references.get(reference);assert(saved&&typeof factory.requireOwnedCustodyHistoryReader==='function'&&factory.requireOwnedCustodyHistoryReader(store)===saved.reader,'Actual owned readonly custody history reference required.');for(const[k,v]of Object.entries(pins))assert.equal(saved.record[k],v,'Readonly custody history pins differ.');return structuredClone(saved.record);
}
export function createCustodyHistoryReader({pool,ensureReady,assertOwned,assertIsolation}){
 assert(pool&&typeof ensureReady==='function'&&typeof assertOwned==='function'&&typeof assertIsolation==='function','Factory-owned isolated history reader required.');let stopped=false,poisoned=false,reader;const active=new Set(),check=()=>{assert(!stopped&&!poisoned,'Readonly custody history owner stopped or uncertain.');assertOwned();};
 const read=input=>{const operation=processLifecycle.runOperation('custody-history',async()=>{
  check();const scope=scopeOf(input);await ensureReady();check();const client=await pool.connect();let began=false;
  try{await assertIsolation(client,{archiveOnly:false});await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');began=true;const result=await client.query('SELECT '+columns+' FROM funded_private.custody_history WHERE reservation_id=$1 AND genesis_hash=$2 AND authority=$3 AND generation_id=$4',[scope.reservationId,scope.genesisHash,scope.authority,scope.generationId]);assert(result.rows.length<=1);const record=decode(result.rows[0],scope);check();await assertIsolation(client,{archiveOnly:false});const ack=await client.query('COMMIT');assert.equal(ack.command,'COMMIT','Readonly history acknowledgement uncertain.');began=false;if(!record)return{record:null,reference:null};const reference=Object.freeze({});references.set(reference,{reader,record:structuredClone(record)});return{record,reference};}
  catch(error){poisoned=true;if(began)try{await client.query('ROLLBACK');}catch{}throw error;}finally{client.release();}
 });active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 reader=Object.freeze({read,stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});return reader;
}
