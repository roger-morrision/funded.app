import test from 'node:test';
import assert from 'node:assert/strict';
import {pairedClaimFixture} from '../helpers/paired-claim-fixture.mjs';
import {pairedXFixture} from '../helpers/paired-x-fixture.mjs';
import {buildPairedClaimTransaction,requirePairedClaimOriginal} from '../../server/paired-claim-intent.mjs';
import * as costs from '../../server/paired-claim-costs.mjs';
import {verifyPairedClaimPhase,requireVerifiedPairedPhase} from '../../server/paired-claim-native-proof.mjs';

// Exact v1 proof hashes from 3bd42082, in SPL / Token-2022 order. Existing
// X plans and immutable receipts depend on these hashes across restarts.
const legacy={
 creator:['4c1f4c1b5ef3e855a4b14c7bd924f358dc26e6a77b0a9b409d77a7f1d7e63942','fe4abd56930d8e68d05a36fd216fb949c703632758a3b23724acec0445447ae2'],
 referral:['3d270b1d20f1e8c6de021a51472c40e67458cba51d67c24ad2a4bada91d54c83','f51e568cb217525dc9e3a3f1f0c06b4b89a966212e2c7f0eb549bceb93d183e4'],
 x:['ae7b40a3ebd8379b22db28b8208984017c830be9bf209c0beb17a16b7c84b63b','c9c8783d1c76e5ead571ba9a11db6766b1d398753a81796f1bc20dc050403a44']
};
async function observed(kind,token2022){
 const f=kind==='x'?await pairedXFixture({token2022}):await pairedClaimFixture({kind,token2022,whole:true});
 const address=kind==='x'?f.context.addresses.destination:f.intent.addresses.recipientToken;
 const payer=kind==='x'?f.intent.authority:f.intent.wallet;
 const a=f.accounts.get(address),data=Buffer.from(a.data);data.writeBigUInt64LE(0n,64);
 // The original bank fixture has no destination at inclusion. Only change
 // the earlier observation to a valid empty ATA. The signed wire is identical.
 const before=structuredClone(f.before);
 before.accounts[address]={owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:data.toString('base64')};
 const held=()=>{
  const keys=f.transaction.compileMessage().accountKeys.map(String),at=keys.indexOf(address),meta=f.native.meta;
  meta.preBalances[at]=meta.postBalances[at];
  meta.postBalances[keys.indexOf(payer)]+=meta.preBalances[at];
  const row=structuredClone(meta.postTokenBalances.find(b=>b.accountIndex===at));
  row.uiTokenAmount.amount='0';meta.preTokenBalances.push(row);
 };
 return{...f,before,address,payer,held,space:token2022?170:165};
}
const proof=async f=>requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);

test('paired v2 reserves wallet ATA rent for creator and referral even if closed after the final account read',async()=>{
 for(const kind of ['creator','referral'])for(const token2022 of [false,true]){
  const f=await observed(kind,token2022);f.before.version=2;
  assert(buildPairedClaimTransaction(f).serializeMessage().equals(f.transaction.serializeMessage()));
  const q=costs.quotePairedClaimCosts(f),rent=String(1000+f.space);
  assert.equal(q.version,2);assert.equal(q.maximumWalletDebitLamports,String(10000+Number(rent)));
  assert.deepEqual(q.rentItems.find(r=>r.kind==='destination-ata'),{address:f.address,payer:f.payer,kind:'destination-ata',space:f.space,lamports:rent});
  assert.equal((await proof(f)).costs.walletRentLamports,rent);
  f.held();
  const retained=(await proof(f)).costs;
  assert.equal(retained.walletRentLamports,'0');assert.equal(retained.maximumWalletDebitLamports,q.maximumWalletDebitLamports);
  assert.equal(retained.rentItems.find(r=>r.kind==='destination-ata').lamports,'0');
  f.before.accounts[f.payer].lamports=String(BigInt(q.maximumWalletDebitLamports)-1n);
  assert.throws(()=>costs.quotePairedClaimCosts(f),/wallet cannot cover/);
 }
});

test('paired v2 X payout caps authority rent at the exact wallet ATA size and keeps the authority floor',async()=>{
 for(const token2022 of [false,true]){
  const f=await observed('x',token2022);f.before.version=2;
  const q=costs.quotePairedClaimCosts(f),rent=1000+f.space;
  assert.equal(q.version,2);assert.equal(q.maximumWalletDebitLamports,'0');
  assert.equal(q.maximumAuthorityDebitLamports,String(6100+rent));
  assert.equal((await proof(f)).costs.authorityRentLamports,String(1100+rent));
  f.held();
  const retained=(await proof(f)).costs;
  assert.equal(retained.authorityRentLamports,'1100');assert.equal(retained.maximumAuthorityDebitLamports,q.maximumAuthorityDebitLamports);
  f.before.accounts[f.payer].lamports=String(3000000000n+BigInt(q.maximumAuthorityDebitLamports)-1n);
  assert.throws(()=>costs.quotePairedClaimCosts(f),/reserve unavailable/);
 }
});

test('paired legacy originals retain their sealed exact proof hashes and an over-cap recreation never publishes',async()=>{
 for(const kind of ['creator','referral','x'])for(const token2022 of [false,true]){
  const f=await observed(kind,token2022);
  assert.equal(f.before.version,1);assert(requirePairedClaimOriginal(f).cryptographicallyComplete);
  assert.equal(await verifyPairedClaimPhase(f),null);
  f.held();
  const p=await proof(f);assert.equal(p.costs.version,1);
  assert.equal(p.proofHash,legacy[kind][Number(token2022)]);
  assert.deepEqual(costs.requirePairedClaimCostQuote(p.costs,f),p.costs);
 }
});

test('paired admission refuses a legacy missing ATA allowance while preserving reserved and proof-only originals',async()=>{
 for(const kind of ['creator','referral','x']){
  const f=await observed(kind,false);
  assert.throws(()=>costs.requirePairedLiveCosts(f),/original-only/);
  const reserved=structuredClone(f.before);reserved.accounts[f.address]=null;
  assert.deepEqual(costs.requirePairedLiveCosts({...f,before:reserved}),costs.quotePairedClaimCosts({...f,before:reserved}));
  f.before.version=2;
  assert.deepEqual(costs.requirePairedLiveCosts(f),costs.quotePairedClaimCosts(f));
 }
});

test('paired rent policy is fixed by the sealed preparation and cannot be selected by a supplied quote',async()=>{
 const f=await observed('creator',false),legacyQuote=costs.quotePairedClaimCosts(f);
 const current={...f,before:{...f.before,version:2}},q=costs.quotePairedClaimCosts(current);
 assert.throws(()=>costs.requirePairedClaimCostQuote(legacyQuote,current));
 assert.throws(()=>costs.requirePairedClaimCostQuote(q,f));
 assert.throws(()=>costs.requirePairedClaimCostQuote({...q,version:1},current));
 for(const version of [0,3,'2',undefined])assert.throws(()=>costs.quotePairedClaimCosts({...f,before:{...f.before,version}}));
});

test('paired pristine reservations require a sealed destination allowance before signer re-entry',async()=>{
 const {pairedSignerUninvoked}=await import('../../server/custody-original-signing.mjs');
 for(const kind of ['creator','referral']){
  const {intent,phase,before,address,original}=await observed(kind,false);
  const {authority,wallet}=intent,{messageHash}=original;
  const pristine=input=>pairedSignerUninvoked({
   request:{family:'paired',phase,authority,adapter:{kind:'paired-phase-v1',input}},
   messageHash,signing:{messageHash,consumed:true},revision:1,signerInvocations:[],
   requiredSigners:[wallet,authority],walletContributions:[{publicKey:wallet,signature:original.signature}]
  });
  const input={intent,phase,before};
  assert.equal(pristine(input),false);
  assert.equal(costs.pairedFundingRentCovered(input),false);
  for(const malformed of [null,{}, {...before,version:3},{...before,accounts:{}}])
   assert.equal(pristine({...input,before:malformed}),false);
  assert.equal(pristine({...input,phase:'vault'}),false);
  before.version=2;
  assert.equal(pristine(input),true);
  assert.equal(pristine({...input,before:{...before,rentExempt:[]}}),false);
  before.accounts[address]=null;
  assert.equal(pristine(input),true);
  before.version=1;
  assert.equal(pristine(input),true);
 }
});

test('paired v2 X funding assigns the idempotent vault ATA allowance to the authority and only the fee to the wallet',async()=>{
 for(const token2022 of [false,true]){
  const f=await pairedClaimFixture({kind:'x',token2022}),{authority,addresses}=f.intent;
  const a=f.accounts.get(addresses.recipientToken),data=Buffer.from(a.data);data.writeBigUInt64LE(0n,64);
  f.before.accounts[addresses.recipientToken]={owner:String(a.owner),executable:false,lamports:String(a.lamports),dataBase64:data.toString('base64')};
  f.before.version=2;
  const q=costs.requirePairedLiveCosts(f),item=q.rentItems.find(i=>i.kind==='destination-ata');
  assert.equal(item.address,addresses.recipientToken);assert.equal(item.payer,authority);
  assert.equal(item.space,token2022?170:165);assert.equal(q.maximumWalletDebitLamports,q.networkFeeLamports);
  assert.equal(q.maximumAuthorityDebitLamports,String(1121+1000+item.space));
 }
});
