import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {readIndexedCommunityBase} from '../../server/community-indexed-base.mjs';

const key=n=>new PublicKey(createHash('sha256').update('OFFLINE-bank-'+n).digest());
const info=data=>({owner:String(TOKEN_PROGRAM_ID),executable:false,lamports:2000000,data:[data.toString('base64'),'base64']});
function fixture(n=2720,pageSizes=[1000,1000,720,0],edit=x=>x){
 const mint=key('mint'),addresses=Array.from({length:n},(_,i)=>String(key(i))).sort(),m=Buffer.alloc(82);m[45]=1;m.writeBigUInt64LE(BigInt(n),36);
 const byAddress=new Map(addresses.map((address,i)=>{const data=Buffer.alloc(165);mint.toBuffer().copy(data);key('wallet'+i).toBuffer().copy(data,32);data.writeBigUInt64LE(1n,64);data[108]=1;return[address,info(data)];})),calls=[];
 const fetchImpl=async(_url,options)=>{const req=JSON.parse(options.body);calls.push(req);let payload;
  if(Array.isArray(req))payload=edit(req.map(r=>({jsonrpc:'2.0',id:r.id,result:{context:{slot:1002},value:[info(m),...r.params[0].slice(1).map(a=>byAddress.get(a))]}})).reverse(),req);
  else{const p=req.params.page,size=pageSizes[p-1];assert.notEqual(size,undefined);const start=pageSizes.slice(0,p-1).reduce((a,b)=>a+b,0);payload={jsonrpc:'2.0',id:req.id,result:{total:size,token_accounts:addresses.slice(start,start+size).map(address=>({address}))}};}
  return new Response(JSON.stringify(payload));};
 const decoded=r=>({...r,owner:new PublicKey(r.owner),data:Buffer.from(r.data[0],'base64')});
 const connection={rpcEndpoint:'https://offline.invalid',getMultipleAccountsInfoAndContext:async keys=>({context:{slot:1002},value:[decoded(info(m)),...keys.slice(1).map(k=>decoded(byAddress.get(String(k))))]})};
 return{mint,addresses,calls,byAddress,fetchImpl,connection,read:()=>readIndexedCommunityBase({connection,mintKey:mint,fetchImpl,retainEvidence:true})};
}

test('complete2720 cohort continues past misleading total/short-page until EMPTY and qualifies28 reordered same-slot fragments',async()=>{
 const f=fixture(),base=await f.read();assert.equal(base.accounts.length,2720);assert.equal(base.supply,2720n);assert.deepEqual(f.calls.filter(x=>!Array.isArray(x)).map(x=>x.params.page),[1,2,3,4]);
 const batch=f.calls.find(Array.isArray);assert.equal(batch.length,28);assert(batch.every(x=>x.params[0].length<=100&&x.params[0][0]===String(f.mint)&&x.params[1].commitment==='finalized'));
 assert.equal(base.bankEvidence.version,2);assert.equal(base.bankEvidence.sameBank,true);assert.equal(base.bankEvidence.slot,1002);assert.equal(base.bankEvidence.fragments.length,28);
});
test('a short page followed by another positive page cannot terminate a legacy-size census',async()=>{const f=fixture(3,[2,1,0]),base=await f.read();assert.equal(base.accounts.length,3);assert.deepEqual(f.calls.map(x=>x.params.page),[1,2,3]);assert.equal(base.bankEvidence.version,1);});
test('fragment errors cannot qualify a mixed, incomplete, duplicated or forged bank',async()=>{
 const changes=[x=>{x[0].result.context.slot++;},x=>{x[0].result.context.slot=0;},x=>{x[0].result.value[0].lamports++;},x=>{x[0].result.value[0].data[0]=Buffer.alloc(82).toString('base64');},x=>{x[0].result.value[1]=null;},x=>{x[0].id=x[1].id;},x=>{x[0].id=300;},x=>{x.pop();},x=>{x.push(structuredClone(x[0]));},x=>{x[0].error={code:-32000};},x=>{x[0].result.value.pop();},x=>{x[0].result.value[1].owner=String(key('wrong-program'));},x=>{x[0].result.value[1].data[0]='!invalid-base64';},x=>{const r=x[0].result.value[1],d=Buffer.from(r.data[0],'base64');d[0]^=1;r.data[0]=d.toString('base64');},x=>{const r=x[0].result.value[1],d=Buffer.from(r.data[0],'base64');d[108]=3;r.data[0]=d.toString('base64');},x=>{const r=x[0].result.value[1],d=Buffer.from(r.data[0],'base64');d.writeBigUInt64LE(2n,64);r.data[0]=d.toString('base64');}];
 for(const change of changes){const f=fixture(100,[100,0],x=>{change(x);return x;});await assert.rejects(f.read());}
});
test('duplicate addresses across distinct pages refuse instead of silently deduplicating',async()=>{
 const f=fixture(3,[2,1,0]),original=f.fetchImpl;f.fetchImpl=async(url,o)=>{const r=await original(url,o),p=JSON.parse(o.body);if(p.params.page===2){const x=await r.json();x.result.token_accounts[0].address=f.addresses[0];return new Response(JSON.stringify(x));}return r;};
 await assert.rejects(readIndexedCommunityBase({connection:f.connection,mintKey:f.mint,fetchImpl:f.fetchImpl}));
});
test('10000 accounts require an eleventh EMPTY page; overflow and absent EMPTY fail closed',async()=>{
 const f=fixture(10000,[...Array(10).fill(1000),0]);const b=await f.read();assert.equal(b.accounts.length,10000);assert.equal(b.bankEvidence.fragments.length,102);assert.equal(f.calls.filter(x=>!Array.isArray(x)).length,11);
 for(const sizes of[[...Array(10).fill(1000),1],[...Array(11).fill(900)]]){const bad=fixture(sizes.reduce((a,b)=>a+b,0),sizes);await assert.rejects(bad.read());}
});
