// Offline copy verification only. Obtain the latest manifest digest separately
// from the backup. This creates no store ownership, SourcePermit or admission;
// normal current policy/SQL/credential/native checks remain mandatory.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {SOLANA_GENESIS} from '../solana-network.js';

export const CUSTODY_RESTORE_TABLES=Object.freeze([
 'public.app_state','public.state_meta','public.account_watchlists','public.state_entities',
 'public.market_activity','public.devnet_metadata','public.rpc_rate_limits','public.launches',
 'public.collections','public.settlements','public.referral_claims','public.auth_records',
 'public.read_model_versions','public.receipt_counts','public.creator_directory','public.receipt_proofs',
 'public.receipt_backfill','public.product_journey_events','public.product_trade_events',
 'public.product_trade_cursors','public.product_trade_gaps','public.product_trade_nontrades',
 'public.discovery_entries','public.discovered_tokens','funded_private.generation_registry',
 'funded_private.sealed_entities','funded_private.trade_referral_scans','funded_private.paired_claim_journal',
 'funded_private.custody_reservations','funded_private.custody_reservation_aliases',
]);
export const CUSTODY_RESTORE_VIEWS=Object.freeze([
 'funded_private.generation_history','funded_private.app_sealed_state','funded_private.custody_history',
]);
export const CUSTODY_RESTORE_RELATIONS=Object.freeze([...CUSTODY_RESTORE_TABLES,...CUSTODY_RESTORE_VIEWS]);
const contextKeys=['generationId','generationIdentityDigest','runtimeReleaseDigest','genesisHash',
 'databaseName','databaseServerIdentitySha256','ownerRole','appRole','custodyWriterRole'];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const plain=value=>value&&[Object.prototype,null].includes(Object.getPrototypeOf(value))&&!Array.isArray(value);
const keys=(value,names,message)=>assert(plain(value)&&Reflect.ownKeys(value).length===names.length
 &&names.every(name=>Object.hasOwn(value,name)&&Object.hasOwn(Object.getOwnPropertyDescriptor(value,name),'value')),message);
const decode=bytes=>JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));

export function verifyCustodyRestoreWitness({manifestBytes,expectedManifestSha256,expectedContext,relations,rewardFile}){
 assert(/^[a-f0-9]{64}$/.test(expectedManifestSha256),'Externally retained latest witness digest required.');
 assert(Buffer.isBuffer(manifestBytes)&&manifestBytes.length>0&&manifestBytes.length<=65536
  &&hash(manifestBytes)===expectedManifestSha256,'Restore witness bytes differ from retained digest.');
 const manifest=decode(manifestBytes);
 keys(manifest,['schemaVersion','kind','reviewedContext','relations','rewardFileSha256'],'Exact custody restore witness format required.');
 assert(manifest.schemaVersion===1&&manifest.kind==='custody-pending-original-copy-v1','Unsupported custody restore witness.');
 keys(expectedContext,contextKeys,'Explicit complete reviewed restore context required.');
 keys(manifest.reviewedContext,contextKeys,'Witness reviewed context differs.');
 assert.equal(expectedContext.genesisHash,SOLANA_GENESIS.devnet,'Reviewed Devnet restore context required.');
 for(const key of contextKeys){
  assert(typeof expectedContext[key]==='string'&&expectedContext[key].length>0,'Explicit reviewed restore context required.');
  assert.equal(manifest.reviewedContext[key],expectedContext[key],'Restore witness has a different reviewed context.');
 }
 keys(manifest.relations,CUSTODY_RESTORE_RELATIONS,'Witness relation inventory must be complete and exact.');
 keys(relations,CUSTODY_RESTORE_RELATIONS,'Restored relation inventory must be complete and exact.');
 assert(Buffer.isBuffer(rewardFile),'Restored reward FILE bytes required.');
 let totalBytes=rewardFile.length,pendingOriginals=0;
 for(const name of CUSTODY_RESTORE_RELATIONS){
  const bytes=relations[name],entry=manifest.relations[name];
  keys(entry,['sha256','rows'],'Exact witnessed relation hash/count required.');
  assert(Buffer.isBuffer(bytes)&&bytes.length>0,'Complete restored relation bytes required.');
  totalBytes+=bytes.length;assert(totalBytes<=384*1024*1024,'Restore copy exceeds the bounded byte inventory.');
  assert(/^[a-f0-9]{64}$/.test(entry.sha256)&&hash(bytes)===entry.sha256,'Restored relation differs from witnessed bytes.');
  const rows=decode(bytes);
  assert(Array.isArray(rows)&&rows.every(plain)&&Number.isSafeInteger(entry.rows)&&entry.rows>=0&&rows.length===entry.rows,'Restored relation row count/format differs.');
  if(name==='funded_private.custody_reservations')pendingOriginals=rows.filter(row=>row.payload?.signing?.consumed===true
   &&row.payload.original&&typeof row.payload.original.transactionBase64==='string'&&row.payload.original.transactionBase64.length>0
   &&typeof row.payload.original.signature==='string'&&row.payload.original.signature.length>0&&!row.payload.terminal).length;
 }
 assert(/^[a-f0-9]{64}$/.test(manifest.rewardFileSha256)&&hash(rewardFile)===manifest.rewardFileSha256,'Restored reward FILE differs from witness.');
 const file=decode(rewardFile);assert(plain(file)&&[1,2].includes(file.version),'Restored reward FILE format differs.');
 assert(pendingOriginals>0,'Retained pending original required for this rehearsal; an empty store cannot establish liability clearance.');
 return Object.freeze({schemaVersion:1,witnessSha256:expectedManifestSha256,relations:CUSTODY_RESTORE_RELATIONS.length,
  pendingOriginals,scope:'Exact witnessed logical row exports and reward FILE bytes only; no current runtime or native financial acceptance.',
  financialAdmission:false,signingAllowed:false,transportAllowed:false,activationAuthorized:false,liabilityClearance:false});
}
