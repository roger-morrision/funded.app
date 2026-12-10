import test from'node:test';import assert from'node:assert/strict';import{Keypair}from'@solana/web3.js';
import{xClaimSourceHash,xClaimFundingFees}from'../server/x-wallet-claim-source.mjs';import{allocationAuditHash}from'../server/allocation-audit-hash.mjs';
const mint=String(Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey),wallet=String(Keypair.fromSeed(new Uint8Array(32).fill(38)).publicKey),sources=['A','B'];
function fixture(){const state={launches:{[mint]:{mint,xUserId:'123',onchainVerified:true}},collections:{},v3Settlements:{},v3CreatorRewardFunding:{},v3XClaims:{}};
 for(const source of sources){state.collections[source]={signature:source,mint,status:'collected',onchainVerified:true};state.v3Settlements[source]={status:'finalized',mint,settlementSignature:source,allocationPlan:{creatorDirected:{xLamports:'100',xUserId:'123'}}};state.v3CreatorRewardFunding[source]={status:'finalized',mint,signature:'funding-original',amount:'200',recipient:'vault',balanceDeltaVerified:true};state.v3XClaims[source]={mint,xUserId:'123',wallet,amountLamports:'100',fundingSignature:'funding-original',batchId:'batch'};}return state;}
test('X immutable source hash excludes display progress but rejects changed principal wallet allocation or original source',()=>{
 const s=fixture(),args={mint,userId:'123',wallet,sources},hash=xClaimSourceHash(s,args);s.v3XClaims.A.verifiedAt='later';s.v3XClaims.A.status='verification-pending';assert.equal(xClaimSourceHash(s,args),hash);
 for(const change of[s=>s.v3CreatorRewardFunding.A.amount='201',s=>s.v3Settlements.B.allocationPlan.creatorDirected.xLamports='101',s=>s.v3XClaims.A.wallet=mint]){const changed=fixture();change(changed);assert.notEqual(xClaimSourceHash(changed,args),hash);}
});
test('shared funding signatures are charged once and absent historical fee data remains explicitly unknown',()=>{
 const s=fixture();assert.equal(xClaimFundingFees(s,{sources,wallet}).fundingFeeProofs,undefined);
 const proofs=[{phase:'automation',signature:'setup-original',feePayer:wallet,feeLamports:'10000'},{phase:'funding',signature:'funding-original',feePayer:wallet,feeLamports:'10000'}];
 for(const source of sources){s.v3CreatorRewardFunding[source].xWalletFeeProofs=proofs;s.v3CreatorRewardFunding[source].xWalletFeeProofsHash=allocationAuditHash(proofs);}
 const got=xClaimFundingFees(s,{sources,wallet});assert.equal(got.fundingFeeProofs.length,2);assert.equal(got.fundingFeeProofs.reduce((n,p)=>n+BigInt(p.feeLamports),0n),20000n);
 s.v3CreatorRewardFunding.B.xWalletFeeProofs[0].feeLamports='999';assert.throws(()=>xClaimFundingFees(s,{sources,wallet}));
});
