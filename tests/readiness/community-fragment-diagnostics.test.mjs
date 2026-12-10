// Explicit offline synthetic RPC banks; never live acceptance evidence.
import test from'node:test';import assert from'node:assert/strict';import{readFile,readdir}from'node:fs/promises';import{join}from'node:path';import{createHash}from'node:crypto';
import{PublicKey}from'@solana/web3.js';import{TOKEN_PROGRAM_ID}from'@solana/spl-token';
import{readIndexedCommunityBase}from'../../server/community-indexed-base.mjs';import{captureExactCommunitySnapshot}from'../../server/community-snapshot.mjs';
import{createFreshOriginalForensics}from'../../scripts/devnet-e2e/community-fresh-capture.mjs';
import{forensicManifest,forensicDirectory,syntheticMigration}from'../helpers/community-capture-forensic-fixture.mjs';
import{communityArchiveFixture}from'./community-archive-fixture.mjs';
const key=n=>String(new PublicKey(createHash('sha256').update('OFFLINE-fragment-diagnostic-'+n).digest()));
function rpcFixture(mint){
 const addresses=Array.from({length:100},(_,i)=>key(i)).sort(),mintData=Buffer.alloc(82);mintData[45]=1;mintData.writeBigUInt64LE(100n,36);
 const raw=data=>({owner:String(TOKEN_PROGRAM_ID),executable:false,lamports:2000000,data:[data.toString('base64'),'base64']}),calls=[],responses=[];
 const fetchImpl=async(_url,o)=>{const q=JSON.parse(o.body);calls.push(q);let payload;
  if(!Array.isArray(q))payload={jsonrpc:'2.0',id:q.id,result:{total:q.params.page===1?100:0,token_accounts:q.params.page===1?addresses.map(address=>({address})):[]}};
  else payload=q.map((r,i)=>({jsonrpc:'2.0',id:r.id,result:{context:{slot:1002+i},value:[raw(mintData),...r.params[0].slice(1).map(()=>{const d=Buffer.alloc(165);new PublicKey(mint).toBuffer().copy(d);new PublicKey(key('wallet')).toBuffer().copy(d,32);d.writeBigUInt64LE(1n,64);d[108]=1;return raw(d);})]}})).reverse();
  responses.push(structuredClone(payload));return new Response(JSON.stringify(payload));};
 return{connection:{rpcEndpoint:'https://offline.invalid/?api-key=NEVER_RETAIN_ENDPOINT'},fetchImpl,calls,responses};
}
test('mixed-slot original response and exact IDs/slots become immutable forensic progress before refusal',async t=>{
 const m=forensicManifest(),directory=await forensicDirectory(t),observer=await createFreshOriginalForensics({manifest:m,directory,migration:syntheticMigration(),assertHeld:async()=>{}}),f=rpcFixture(m.eligibilityMint);
 await assert.rejects(readIndexedCommunityBase({...f,mintKey:new PublicKey(m.eligibilityMint),onProgress:observer.onProgress}),/slot\/request identity/);
 const names=await readdir(observer.directory);assert.deepEqual(names,['progress-0001.json']);const path=join(observer.directory,names[0]),bytes=await readFile(path),row=JSON.parse(bytes);
 assert.equal(row.status,'forensic-only');assert.equal(row.positiveEvidence,false);assert.equal(row.progress.phase,'indexed-fragments-received');assert.equal(row.progress.forensicOnly,true);assert.equal(row.progress.positiveEvidence,false);
 assert.deepEqual(row.progress.observed,[{requestId:2,slot:1003},{requestId:1,slot:1002}]);assert.deepEqual(row.progress.requests.map(r=>r.id),[1,2]);assert.deepEqual(row.progress.response,f.responses.at(-1));
 assert(!bytes.toString().includes('NEVER_RETAIN_ENDPOINT'));assert(!bytes.toString().includes('offline.invalid'));await assert.rejects(observer.onBase({}));assert(bytes.equals(await readFile(path)));
});
test('observer receives a clone and cannot repair mixed slots or mutate the original response',async()=>{
 const m=forensicManifest(),f=rpcFixture(m.eligibilityMint);let calls=0;
 await assert.rejects(readIndexedCommunityBase({...f,mintKey:new PublicKey(m.eligibilityMint),onProgress:async e=>{calls++;for(const row of e.response)row.result.context.slot=1002;e.observed=[];e.requests=[];}}),/slot\/request identity/);
 assert.equal(calls,1);assert.equal(f.responses.at(-1)[0].result.context.slot,1003);
});
test('default reader without a forensic hook retains exactly the same refusal and request count',async()=>{
 const m=forensicManifest(),f=rpcFixture(m.eligibilityMint);await assert.rejects(readIndexedCommunityBase({...f,mintKey:new PublicKey(m.eligibilityMint)}),/slot\/request identity/);assert.equal(f.calls.length,3);
});
test('tagged observer failure stops actual capture before fallback or positive evidence publication',async t=>{
 const f=await communityArchiveFixture(t),r=rpcFixture(String(f.eligibility)),original=Error('Synthetic file durability failure');let fallback=0,positive=0;
 f.connection.rpcEndpoint=r.connection.rpcEndpoint;t.mock.method(globalThis,'fetch',r.fetchImpl);f.connection.getTokenLargestAccounts=async()=>{fallback++;return{context:{slot:1002},value:f.addresses.map(address=>({address}))};};
 await assert.rejects(captureExactCommunitySnapshot({connection:f.connection,mint:f.eligibility,launchMint:f.launch,migrationSignature:f.migrationSignature,
  onProgress:async e=>{if(e.phase==='indexed-fragments-received')throw original;},onEvidence:async()=>{positive++;}}),error=>error.name==='CommunityFragmentObserverError'&&error.cause===original);
 assert.equal(fallback,0);assert.equal(positive,0);
});
