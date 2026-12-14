import test from 'node:test';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {readFile,readdir} from 'node:fs/promises';import {join} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {communityArchiveFixture} from './community-archive-fixture.mjs';
import {communityFragmentedBankEvidence,communityBankDigest} from '../../server/community-bank-evidence.mjs';
import {verifyCommunitySnapshotArchive,createCommunitySnapshotArchive} from '../../server/community-snapshot-archive.mjs';

async function fixture(t){
 const f=await communityArchiveFixture(t),record=await f.service().prepare(f.input),original=JSON.parse(await readFile(join(f.directory,record.snapshotEvidence.sha256+'.json'),'utf8')),p=structuredClone(original),old=p.evidence.bankEvidence;
 const rows=structuredClone(old.accounts);for(let i=0;i<98;i++){
  const address=String(new PublicKey(createHash('sha256').update('OFFLINE-zero-'+i).digest())),account=structuredClone(old.accounts[0].account),data=Buffer.from(account.dataBase64,'base64');data.writeBigUInt64LE(0n,64);account.dataBase64=data.toString('base64');rows.push({address,account});
 }rows.sort((a,b)=>a.address<b.address?-1:a.address>b.address?1:0);
 const addresses=rows.map(r=>r.address),info=r=>({...r,owner:new PublicKey(r.owner),data:Buffer.from(r.dataBase64,'base64')}),parts=[];
 for(let i=0;i<2;i++){const slice=rows.slice(i*99,(i+1)*99);parts.push({requestId:i+1,addresses:[f.eligibility,...slice.map(r=>r.address)],context:{slot:1002},infos:[info(old.mint.account),...slice.map(r=>info(r.account))]});}
 p.evidence.bankEvidence=communityFragmentedBankEvidence({mintKey:f.eligibility,fragments:parts,discovery:{method:'getTokenAccounts',mintField:'mint',pageLimit:1000,completeThroughEmptyPage:true,
  pages:[{page:1,addresses,sha256:communityBankDigest(addresses)},{page:2,addresses:[],sha256:communityBankDigest([])}],addressListSha256:communityBankDigest(addresses)}});
 p.evidence.baseAccounts=rows.map(r=>{const data=Buffer.from(r.account.dataBase64,'base64');return{account:r.address,wallet:String(new PublicKey(data.subarray(32,64))),balance:String(data.readBigUInt64LE(64))};});
 return{f,p,original};
}
const rehash=p=>{for(const part of p.evidence.bankEvidence.fragments){const{sha256,...content}=part;part.sha256=communityBankDigest(content);}};
test('a complete raw fragmented bank verifies real signed migration/replay and legacy v1 remains valid',async t=>{
 const{p,original}=await fixture(t);assert.equal(verifyCommunitySnapshotArchive(original).qualifiedExactBank,true);
 const got=verifyCommunitySnapshotArchive(p);assert.equal(got.qualifiedExactBank,true);assert.deepEqual(got.snapshot,p.snapshot);
});
test('recomputed fragment hashes cannot hide wrong slot/mint/header/layout/coverage/index provenance or base',async t=>{
 const{p}=await fixture(t),changes=[
  x=>{x.fragments[1].observedContext.slot--;},x=>{x.fragments[1].mint.account.lamports++;},x=>{x.fragments[1].requestId=1;},x=>{x.fragments.pop();},
  x=>{x.fragments[1].addresses[1]=x.fragments[0].addresses[1];},x=>{x.fragments[1].accounts=[];},x=>{x.accounts[0].account.executable=true;},
  x=>{x.discovery.pages.pop();},x=>{x.discovery.addressListSha256='0'.repeat(64);},x=>{x.fragments[0].accounts[0].account.owner=String(new PublicKey(Buffer.alloc(32,4)));},
  x=>{x.mintContextSlot--;},x=>{x.source='indexed-atomic-bank';},x=>{x.commitment='confirmed';}
 ];
 for(const change of changes){const q=structuredClone(p);change(q.evidence.bankEvidence);rehash(q);assert.throws(()=>verifyCommunitySnapshotArchive(q));}
 for(const mutate of[d=>{d[108]=3;},d=>{d.writeBigUInt64LE(101n,64);},d=>{d[0]^=1;}]){const q=structuredClone(p),b=q.evidence.bankEvidence,part=b.fragments[0],row=part.accounts[0],data=Buffer.from(row.account.dataBase64,'base64');mutate(data);row.account.dataBase64=data.toString('base64');b.accounts[0]=structuredClone(row);rehash(q);assert.throws(()=>verifyCommunitySnapshotArchive(q));}
 const mismatch=structuredClone(p);mismatch.evidence.baseSlot--;assert.throws(()=>verifyCommunitySnapshotArchive(mismatch));
});
test('a failed fragmented proof cannot publish a content-addressed positive archive',async t=>{
 const{f,p}=await fixture(t),directory=join(f.directory,'rejected-fragment'),archive=createCommunitySnapshotArchive({directory});
 p.evidence.bankEvidence.fragments[1].observedContext.slot++;rehash(p);
 await assert.rejects(archive.save(p));assert.deepEqual(await readdir(directory).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e)),[]);
});
test('actual indexed capture publishes fragmented bank then restarts offline without any recapture',async t=>{
 const{f,p}=await fixture(t),bank=p.evidence.bankEvidence,raw=new Map(bank.accounts.map(r=>[r.address,r.account]));
 f.connection.rpcEndpoint='https://offline.invalid';
 const rpc=r=>({...r,data:[r.dataBase64,'base64']});
 t.mock.method(globalThis,'fetch',async(_url,o)=>{const q=JSON.parse(o.body);return new Response(JSON.stringify(Array.isArray(q)
  ?q.map(r=>({jsonrpc:'2.0',id:r.id,result:{context:{slot:1002},value:[rpc(bank.mint.account),...r.params[0].slice(1).map(a=>rpc(raw.get(a)))]}})).reverse()
  :{jsonrpc:'2.0',id:q.id,result:{total:q.params.page===1?100:0,token_accounts:q.params.page===1?bank.accounts.map(r=>({address:r.address})):[]}}));});
 f.connection.getTokenLargestAccounts=async()=>{throw Error('The indexed fragments must be retained');};
 f.connection.getMultipleAccountsInfoAndContext=async()=>{throw Error('No oversized single-account read');};
 // The original fixture's first record belongs to the legacy test only. Use a
 // fresh isolated in-memory store, preserving its original archive unchanged.
 const state={communityDrops:{}},store={read:async()=>structuredClone(state),transaction:async fn=>fn(state)};
 const service=f.service({store}),record=await service.prepare(f.input),payload=JSON.parse(await readFile(join(f.directory,record.snapshotEvidence.sha256+'.json'),'utf8'));
 assert.equal(payload.evidence.bankEvidence.version,2);assert.equal(payload.evidence.bankEvidence.accounts.length,100);
 assert.equal(verifyCommunitySnapshotArchive(payload).qualifiedExactBank,true);
 t.mock.method(globalThis,'fetch',async()=>{throw Error('No later bank substitution');});
 assert.deepEqual(await service.prepared(f.launch),record);
});
