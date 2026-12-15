import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {pairedClaimFixture} from '../helpers/paired-claim-fixture.mjs';
import {pairedXFixture} from '../helpers/paired-x-fixture.mjs';
import {requireVerifiedPairedPhase,verifyPairedClaimPhase} from '../../server/paired-claim-native-proof.mjs';
import {verifyPairedClaimNativeCosts} from '../../server/paired-claim-costs.mjs';

// Exact legacy-message RPC shape. These are synthetic transaction-local
// records, not an assertion that a validator accepted a standalone dust deposit.
const keyBytes=v=>new PublicKey(v).toBuffer();
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
async function fixture(kind='creator',token2022=false,extra=1){
 const f=kind==='x'?await pairedXFixture({token2022}):await pairedClaimFixture({kind,token2022,whole:true});
 const {intent:i,before,native,transaction}=f,meta=native.meta;
 const address=kind==='x'?f.context.addresses.destination:i.addresses.recipientToken;
 const payer=kind==='x'?i.authority:i.wallet;
 const keys=transaction.compileMessage().accountKeys.map(String),at=a=>keys.indexOf(String(a));
 const destination=at(address),space=token2022?170:165,minimum=1000+space;
 const pre=extra==='full'?minimum:extra==='above'?minimum+10:extra;
 const amount=Math.max(0,minimum-pre),system=SystemProgram.programId,token=i.tokenProgram;
 const account=f.accounts.get(address),data=Buffer.from(account.data);data.writeBigUInt64LE(0n,64);
 before.version=2;
 before.accounts[address]={owner:token,executable:false,lamports:String(minimum),dataBase64:data.toString('base64')};
 meta.preBalances[destination]=pre;meta.postBalances[destination]=Math.max(pre,minimum);
 meta.postBalances[at(payer)]+=minimum-amount;
 account.lamports=meta.postBalances[destination];
 const raw=(program,addresses,data)=>({programIdIndex:at(program),accounts:addresses.map(at),data:bs58.encode(Buffer.from(data))});
 const index=transaction.instructions.findIndex(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
 const instructions=[
  raw(token,[i.quoteMint],[21,7,0]), // GetAccountDataSize(ImmutableOwner)
  ...(amount?[raw(system,[payer,address],[2,0,0,0,...u64(amount)])]:[]),
  raw(system,[address],[8,0,0,0,...u64(space)]),
  raw(system,[address],[1,0,0,0,...keyBytes(token)]),
  raw(token,[address],[22]), // InitializeImmutableOwner
  raw(token,[address,i.quoteMint],[18,...keyBytes(i.wallet)]) // InitializeAccount3
 ];
 meta.innerInstructions=[{index,instructions}];
 return{...f,meta,pre,minimum,amount,address,payer,destination,at,index};
}

test('paired v2 accepts only the exact native ATA prefund difference for both token programs and all wallet deliveries',async()=>{
 for(const kind of ['creator','referral','x'])for(const token2022 of [false,true]){
  const f=await fixture(kind,token2022),verified=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);
  const costs=verified.costs,rent=costs.rentItems.find(r=>r.kind==='destination-ata');
  assert.equal(rent.prefundedLamports,'1');assert.equal(rent.lamports,String(f.minimum-1));
  assert.equal(rent.address,f.address);assert.equal(rent.payer,f.payer);
  const max=kind==='x'?costs.maximumAuthorityDebitLamports:costs.maximumWalletDebitLamports;
  const actual=f.meta.preBalances[f.at(f.payer)]-f.meta.postBalances[f.at(f.payer)];
  assert.equal(actual,Number(max)-1);
  f.before.version=1;
  assert.equal(await verifyPairedClaimPhase(f),null,'Legacy native proof cannot adopt the new classification.');
 }
});

test('paired v2 fully prefunded system destinations require allocation and assignment with no transfer',async()=>{
 for(const extra of ['full','above']){
  const f=await fixture('creator',false,extra);
  const verified=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);
  const item=verified.costs.rentItems.find(r=>r.kind==='destination-ata');
  assert.equal(item.lamports,'0');assert.equal(item.prefundedLamports,String(f.pre));
  f.meta.innerInstructions=undefined;assert.equal(await verifyPairedClaimPhase(f),null);
 }
});

test('paired prefund rejects misattributed, incomplete, duplicate and unrecognized inner instructions',async()=>{
 const f=await fixture('referral',true),good=structuredClone(f.meta),check=()=>verifyPairedClaimNativeCosts(f);
 assert.doesNotThrow(check);
 const changes=[
  (m,g)=>{m.innerInstructions=[g,g];},m=>{delete m.innerInstructions;},(m,g)=>g.index++,
  (m,g,a)=>a.splice(1,1),(m,g,a)=>a.splice(2,1),(m,g,a)=>a.splice(3,1),
  (m,g,a)=>a.push(a[1]),(m,g,a)=>a.reverse(),(m,g,a)=>{a[1].accounts.reverse();},
  (m,g,a)=>{a[1].accounts[0]=f.at(f.intent.authority);},(m,g,a)=>{a[2].accounts[0]=f.at(f.intent.wallet);},
  (m,g,a)=>{a[1].data=bs58.encode(Buffer.from([2,0,0,0,...u64(f.amount+1)]));},
  (m,g,a)=>{a[2].data=bs58.encode(Buffer.from([8,0,0,0,...u64(165)]));},
  (m,g,a)=>{a[3].data=bs58.encode(Buffer.from([1,0,0,0,...keyBytes(f.intent.wallet)]));},
  (m,g,a)=>{a[4].programIdIndex=f.at(SystemProgram.programId);},
  (m,g,a)=>{a[5].data=bs58.encode(Buffer.from([18,...keyBytes(f.intent.authority)]));},
  (m,g,a)=>{a[5].accounts[1]=f.at(f.intent.mint);},
  (m,g,a)=>{a[1]={parsed:{type:'transfer',info:{lamports:f.amount}}};},
  (m,g,a)=>{a[2].stackHeight=3;},(m,g,a)=>{a[1].unexpected=true;},
  m=>m.postBalances[f.destination]++,m=>m.postBalances[f.at(f.payer)]++,
  m=>m.postBalances[f.at(f.intent.authority)]--,
  m=>m.preTokenBalances.push({...m.postTokenBalances.find(b=>b.accountIndex===f.destination)})
 ];
 for(const [n,change]of changes.entries()){
  Object.assign(f.meta,structuredClone(good));const g=f.meta.innerInstructions[0];
  change(f.meta,g,g.instructions);assert.throws(check,'mutation '+n);
 }
 Object.assign(f.meta,good);
 const ix=f.transaction.instructions[f.index];
 ix.data[0]=0;assert.throws(check,'Only the canonical CreateIdempotent can account for this prefund.');
});

test('paired prefund still requires exact post-token ownership, native conservation and transaction-local delivery',async()=>{
 const f=await fixture('creator'),good=structuredClone(f.meta);
 assert(await verifyPairedClaimPhase(f));
 for(const change of [
  b=>{b.owner=f.intent.authority;},b=>{b.programId=String(SystemProgram.programId);},
  b=>{b.mint=f.intent.mint;},b=>{b.uiTokenAmount.amount='1';},b=>b.uiTokenAmount.decimals++
 ]){
  Object.assign(f.meta,structuredClone(good));change(f.meta.postTokenBalances.find(b=>b.accountIndex===f.destination));
  assert.equal(await verifyPairedClaimPhase(f),null);
 }
 Object.assign(f.meta,good);f.meta.preBalances[f.destination]++;
 assert.equal(await verifyPairedClaimPhase(f),null);
});
