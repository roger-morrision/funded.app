import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {deriveAgencyPolicyV3,decodeAgencyPolicyV3,decodeAgencyClaimV3,deriveAgencyVaultsV3} from '../../agency-mint-router-v3.js';
import {deriveMintClaimV3} from '../../mint-router-v3.js';
import {verifyV3PumpCollection} from '../../server/v3-collection-proof.mjs';

export function reconcileNativeBudgets({collected,categoryLamports,settled,paidLamports,routerSpendable,creditBase}) {
  assert.equal(categoryLamports.length,8);assert.equal(paidLamports.length,8);
  assert.equal(creditBase.length,8);assert(creditBase.every(n=>n===0n),'Conversion credits require separate attribution.');
  assert.equal(settled,collected,'Not every native collection is settled.');
  assert.deepEqual(categoryLamports,paidLamports,'Claim totals differ from cumulative policy allocations.');
  const allocated=categoryLamports.reduce((a,b)=>a+b,0n),dust=collected-allocated;
  assert(dust>=0n&&dust<8n,'Native carry dust is outside its eight-category bound.');
  assert.equal(routerSpendable,dust,'Router balance does not reconcile to native rounding dust.');
  return{collectedLamports:String(collected),allocatedLamports:String(allocated),routerRoundingDustLamports:String(dust),categoryLamports:categoryLamports.map(String)};
}
const keysOf=tx=>{const message=tx.transaction.message;return message.getAccountKeys?message.getAccountKeys({accountKeysFromLookups:tx.meta.loadedAddresses}).keySegments().flat():message.accountKeys;};
const instructionData=ix=>typeof ix.data==='string'?Buffer.from(bs58.decode(ix.data)):Buffer.from(ix.data);
const settlementDiscriminators=['settle_agency_mint_v3','settle_agency_mint_v3_auto'].map(name=>createHash('sha256').update('global:'+name).digest().subarray(0,8));

// This verifier deliberately rejects converted-token credits. Display receivers
// omit agency spending and directed rounding, so they cannot close the ledger.
export async function verifyNativeAgencySettlements({connection,programId,mint,creatorWallet,collections}) {
  const program=new PublicKey(programId),policyAccount=await connection.getAccountInfo(deriveAgencyPolicyV3(program,mint).address,'finalized');
  assert.equal(policyAccount?.data?.length,663,'A modern native agency policy is required.');
  const authority=new PublicKey(policyAccount.data.subarray(72,104));
  const policy=decodeAgencyPolicyV3(policyAccount,{programId:program,mint,creator:creatorWallet,initialAuthority:authority});
  const categories=Array(8).fill(0n),receipts=[],seen=new Set();let collected=0n,routerAddress;
  for(const row of collections.filter(r=>BigInt(r.collectedLamports||0)>0n)) {
    assert(!seen.has(row.signature),'Duplicate collection in accounting input.');seen.add(row.signature);
    const tx=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
    const proof=await verifyV3PumpCollection({transaction:tx,signature:row.signature,programId:program,mint,expectedLamports:row.collectedLamports});
    assert(proof,'Collection lacks finalized Pump instruction and router credit proof.');collected+=proof.expectedLamports;
    if(routerAddress)assert.equal(String(proof.router),String(routerAddress));else routerAddress=proof.router;
    const address=deriveMintClaimV3(program,mint,proof.claimId),account=await connection.getAccountInfo(address,'finalized');
    if(!account)throw Object.assign(new Error('Native collection has not settled yet.'),{code:'SETTLEMENT_PENDING'});
    const claim=decodeAgencyClaimV3(account,{programId:program,mint,claimId:proof.claimId,expectedLamports:proof.expectedLamports});
    claim.categoryLamports.forEach((n,i)=>{categories[i]+=n;});let settlement=null;
    for(const candidate of await connection.getSignaturesForAddress(address,{limit:10},'finalized')) {
      if(candidate.err)continue;
      const receipt=await connection.getTransaction(candidate.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});if(!receipt?.meta||receipt.meta.err)continue;
      const keys=keysOf(receipt),message=receipt.transaction.message;
      if(!(message.compiledInstructions||message.instructions).some(ix=>keys[ix.programIdIndex].equals(program)&&settlementDiscriminators.some(d=>instructionData(ix).subarray(0,8).equals(d))))continue;
      assert(receipt.slot>=tx.slot);assert(keys.slice(0,message.header.numRequiredSignatures).some(k=>k.equals(authority)));
      const vaults=deriveAgencyVaultsV3(program,mint),rent=BigInt(await connection.getMinimumBalanceForRentExemption(0,'finalized'));let debit=0n;
      for(let i=0;i<8;i++) {
        const at=keys.findIndex(k=>k.equals(vaults[i]));assert(at>=0);
        const before=BigInt(receipt.meta.preBalances[at]),after=BigInt(receipt.meta.postBalances[at]),amount=claim.categoryLamports[i];
        assert.equal(after-before,amount+(amount>0n&&before<rent?rent-before:0n));debit+=amount;
      }
      const routerAt=keys.findIndex(k=>k.equals(new PublicKey(proof.router)));assert(routerAt>=0);
      assert.equal(BigInt(receipt.meta.preBalances[routerAt])-BigInt(receipt.meta.postBalances[routerAt]),debit);
      settlement={signature:candidate.signature,slot:receipt.slot};break;
    }
    assert(settlement,'Finalized settlement transfer receipt is unavailable.');receipts.push({collectionSignature:row.signature,settlement});
  }
  assert(receipts.length>0,'No finalized collections to reconcile.');
  const router=await connection.getAccountInfo(new PublicKey(routerAddress),'finalized');
  const rent=await connection.getMinimumBalanceForRentExemption(router.data.length,'finalized');
  const result=reconcileNativeBudgets({collected,categoryLamports:categories,settled:policy.settledLamports,paidLamports:policy.paidLamports,routerSpendable:BigInt(router.lamports)-BigInt(rent),creditBase:Array.from({length:8},(_,i)=>policyAccount.data.readBigUInt64LE(447+8*i))});
  return{...result,receipts,scope:'Finalized native collections and all eight on-chain category allocations, including agency and router dust'};
}
