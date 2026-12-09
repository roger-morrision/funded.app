import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
const BUCKET='communityExecutions',META='__qa_archive_barriers_v1';
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function configurations(state){
 assert(!Object.hasOwn(state,BUCKET)||plain(state[BUCKET]),'QA archive barrier journal is corrupt.');
 assert(!Object.hasOwn(state[BUCKET]||{},META)||plain(state[BUCKET][META]),'QA archive barrier map is corrupt.');
 return state[BUCKET]?.[META]||{};
}
function configuration(c){
 assert(plain(c)&&c.version===1&&c.cluster==='devnet'&&c.genesisHash===DEVNET_GENESIS_HASH,'QA archive barrier configuration is corrupt.');
 for(const k of ['mint','authority','programId'])assert.equal(new PublicKey(c[k]).toBase58(),c[k]);
 assert(hex(c.approvedHash)&&hex(c.proposalHash));return c;
}
function releaseProof(r,c){
 assert(plain(r)&&r.version===1&&hex(r.manifestHash)&&hex(r.root)&&hex(r.snapshotHash));
 for(const k of ['mint','authority','programId','approvedHash','proposalHash'])assert.equal(r[k],c[k],'QA archive barrier release scope changed.');
 assert(bs58.decode(r.migrationSignature).length===64&&Number.isSafeInteger(r.migrationSlot)&&r.migrationSlot>0);
 assert(r.claimWindowSeconds===300&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>0);
 for(const p of [r.serverArchive,r.independentArchive])assert(plain(p)&&hex(p.sha256)&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.migrationSlot===r.migrationSlot,'QA archive barrier requires both persisted original archive pointers.');
 assert.notEqual(r.serverArchive.sha256,r.independentArchive.sha256,'QA archive barrier requires independent archive provenance.');
 return r;
}
function savedBarrier(row,c){
 assert(plain(row),'Saved QA archive barrier is corrupt.');assert.deepEqual(row.configuration,c,'QA archive barrier is immutable.');configuration(row.configuration);assert(['pending','released'].includes(row.status));
 if(row.status==='released'){releaseProof(row.release,c);assert.equal(row.releaseHash,allocationAuditHash(row.release));}return row;
}
export async function readCommunityQaArchiveBarrier({store,configuration:input}){
 const c=configuration(input),map=configurations(await store.read());assert(Object.hasOwn(map,c.mint),'Required original QA archive barrier is missing.');return structuredClone(savedBarrier(map[c.mint],c));
}
// Operator-only durable fence. No HTTP route can arm, release or remove it.
export async function armCommunityQaArchiveBarrier({store,connection,configuration:input}){
 const c=configuration(input);assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
 return store.update(state=>{
  const map=configurations(state),old=map[c.mint];
  if(Object.hasOwn(map,c.mint))return structuredClone(savedBarrier(old,c));
  assert(!Object.keys(state[BUCKET]||{}).some(k=>k.startsWith(`community:${c.mint}:`)),'QA archive barrier must precede original financial attempts.');
  const row={configuration:structuredClone(c),status:'pending'};
  ((state[BUCKET]||={})[META]||={})[c.mint]=row;return structuredClone(row);
 });
}
// Caller must authenticate both raw archives before publishing this release.
export async function releaseCommunityQaArchiveBarrier({store,release}){
 return store.update(state=>{
  const row=configurations(state)[release?.mint];assert(row,'QA archive barrier was not armed.');
  const c=configuration(row.configuration),r=releaseProof(release,c);
  assert(row.status==='pending'||row.status==='released');
  if(row.status==='released'){assert.deepEqual(row.release,r,'QA archive barrier release is immutable.');assert.equal(row.releaseHash,allocationAuditHash(r));return structuredClone(row);}
  row.release=structuredClone(r);row.releaseHash=allocationAuditHash(r);row.status='released';return structuredClone(row);
 });
}
export function enforceCommunityQaArchiveBarrier({state,intent,expiresAt}){
 const map=configurations(state),row=map[intent.mint],bound=state[BUCKET]?.__mint_budgets_v1?.[intent.mint]?.archiveBarrierProposalHash;
 if(!Object.hasOwn(map,intent.mint)){assert(!bound,'QA archive barrier required by the immutable selected-mint budget is missing.');return false;}
 assert(plain(row),'Saved selected-mint QA archive barrier is corrupt.');
 const c=configuration(row.configuration);
 if(bound)assert.equal(c.proposalHash,bound,'QA archive barrier differs from its immutable selected-mint budget.');
 assert.equal(c.mint,intent.mint);for(const k of ['programId','approvedHash'])assert.equal(c[k],intent[k]);
 const authority=intent.kind==='snapshot-approval-v1'&&intent.action==='approve'?intent.protocolAuthority:intent.authority;
 assert.equal(c.authority,authority,'QA archive barrier authority differs.');
 // Expired normal close remains the production journal's separately proved path.
 if(intent.kind==='community-close-v1'&&intent.action==='close')return true;
 assert.equal(row.status,'released','QA archive barrier is pending; both original raw archives must persist before signing or sending.');
 const r=releaseProof(row.release,c);assert.equal(row.releaseHash,allocationAuditHash(r),'QA archive barrier release is corrupt.');
 if(expiresAt!==undefined)assert.equal(expiresAt,r.expiresAt,'QA archive barrier frozen delivery deadline differs.');
 assert.equal(r.root,intent.root);assert.equal(r.snapshotHash,intent.snapshotHash);return true;
}
