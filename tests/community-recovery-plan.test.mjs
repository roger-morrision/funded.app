import test from'node:test';import assert from'node:assert/strict';import{PublicKey}from'@solana/web3.js';
import{communityLeaf}from'../community-merkle.js';import{communityAddresses}from'../server/community-claim-chain.mjs';
import{buildCommunityRecoveryPlan}from'../server/community-recovery-plan.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
function fixture(){const programId=key(1),mint=key(2),authority=key(3),recipient=key(4),{drop,payment}=communityAddresses({programId,mint,authority,recipient});
 const leaf={recipient,amount:'100',index:0,proof:[]},root=communityLeaf({drop:String(drop),...leaf}).toString('hex');
 return{cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',bankSlot:100,at:1001,
  entries:[{programId,mint,authority,reservedBaseUnits:'100',manifest:{drop:String(drop),root,snapshotHash:'a'.repeat(64),expiresAt:1000,totalAmount:'100',leaves:[leaf]}}],payments:new Map([[String(payment),null]])};}
test('expired original allocation yields exact separately identified recovery proposal without rewriting deadline',()=>{
 const f=fixture(),before=structuredClone(f.entries),r=buildCommunityRecoveryPlan(f);assert.equal(r.status,'requires-separate-compensation');assert.equal(r.recipients.length,1);assert.equal(r.recipients[0].amountBaseUnits,'100');assert.equal(r.recipients[0].originalExpiresAt,1000);assert.deepEqual(f.entries,before);
 assert.equal(buildCommunityRecoveryPlan({...f,bankSlot:101,at:1002}).planHash,r.planHash);
});
test('missing bank coverage, altered Merkle amount and active claim window reject recovery',()=>{
 const f=fixture();assert.throws(()=>buildCommunityRecoveryPlan({...f,payments:new Map()}),/bank/i);
 f.entries[0].manifest.leaves[0].amount='99';assert.throws(()=>buildCommunityRecoveryPlan(f),/proof/i);
 const g=fixture();assert.throws(()=>buildCommunityRecoveryPlan({...g,at:999}),/expired/i);
});
test('network confusion and duplicate original leaves never authorize compensation',()=>{
 const f=fixture();assert.throws(()=>buildCommunityRecoveryPlan({...f,cluster:'mainnet-beta'}),/Devnet/i);
 f.entries.push(structuredClone(f.entries[0]));assert.throws(()=>buildCommunityRecoveryPlan(f),/duplicate/i);
});
test('a second self-consistent manifest for the same drop cannot duplicate an original entitlement',()=>{
 const f=fixture(),changed=structuredClone(f.entries[0]);changed.manifest.leaves[0].amount='90';
 changed.manifest.totalAmount='90';changed.manifest.root=communityLeaf({drop:changed.manifest.drop,...changed.manifest.leaves[0]}).toString('hex');
 f.entries.push(changed);assert.throws(()=>buildCommunityRecoveryPlan(f),/duplicate/i);
});
