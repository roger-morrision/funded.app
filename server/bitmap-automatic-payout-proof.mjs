import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {rewardReserveAddress} from './automatic-reward-chain.mjs';
import {parseCycleFields} from './reward-account-codec.mjs';
import {bitmapPaid,rewardDiscriminator} from './reward-rent.mjs';
import {rewardPayoutProof} from './reward-payout-evidence.mjs';

// Bitmap payouts retain the paid bit on the cycle instead of creating a
// per-recipient legacy account. Verify both that bit and the exact transfer.
export async function loadBitmapAutomaticPayoutProof({connection,programId,authority,schedule,recipient,addresses,leaf,payment}){
  assert.equal(payment.payment,addresses.cycle.toBase58());assert.equal(schedule.cycle,addresses.cycle.toBase58());
  const[tx,account]=await Promise.all([
    connection.getTransaction(payment.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
    connection.getAccountInfo(addresses.cycle,'finalized')]);
  assert.equal(account?.owner.toBase58(),programId);
  const saved=parseCycleFields(account),manifest=schedule.manifest;assert.equal(manifest.asset,'SOL');
  // Expiry releases an unpayable remainder and clears the reserved flag while
  // retaining paid bits permanently. Those historical credits remain valid.
  assert([0,1].includes(Buffer.from(account.data)[173]),'Invalid bitmap reservation flag.');
  assert(saved?.bitmap&&bitmapPaid(saved.bitmap,leaf.index),'The bitmap entitlement must be paid on chain.');
  for(const[name,value]of Object.entries({vault:addresses.vault.toBase58(),cycleId:manifest.cycleId,root:manifest.root,
    asset:'SOL',totalAmount:manifest.totalAmount,leafCount:manifest.leaves.length,cutoffAt:schedule.cutoffAt,payoutAt:schedule.payoutAt}))
    assert.equal(saved[name],value,`Frozen bitmap cycle ${name} differs.`);
  assert(BigInt(saved.distributedAmount)>=BigInt(leaf.amount)&&BigInt(saved.distributedAmount)<=BigInt(manifest.totalAmount));
  assert(tx?.meta?.err===null&&tx.transaction.signatures.includes(payment.signature));
  assert(Number.isSafeInteger(tx.slot)&&tx.slot>0&&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>=schedule.payoutAt);
  const message=tx.transaction.message,keys=[...(message.accountKeys||message.staticAccountKeys||[]),
    ...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])].map(key=>key.toBase58());
  assert.equal(message.header.numRequiredSignatures,1);assert.equal(keys[0],String(authority));
  assert(Number.isSafeInteger(tx.meta.fee)&&tx.meta.fee>0);
  for(const balances of [tx.meta.preBalances,tx.meta.postBalances])
    assert(Array.isArray(balances)&&balances.length===keys.length&&balances.every(value=>Number.isSafeInteger(value)&&value>=0));
  const expected=[String(authority),addresses.vault.toBase58(),rewardReserveAddress({programId,vault:addresses.vault,asset:'SOL'}).toBase58(),
    addresses.cycle.toBase58(),recipient,SystemProgram.programId.toBase58()];
  const head=Buffer.alloc(24);rewardDiscriminator('global','payout_bitmap_sol').copy(head);
  head.writeBigUInt64LE(BigInt(leaf.amount),8);head.writeUInt32LE(leaf.index,16);head.writeUInt32LE(leaf.proof.length,20);
  const data=Buffer.concat([head,...leaf.proof.map(hex=>Buffer.from(hex,'hex'))]);
  assert.equal((message.instructions||message.compiledInstructions||[]).filter(ix=>keys[ix.programIdIndex]===programId
    &&isDeepStrictEqual(Array.from(ix.accounts||ix.accountKeyIndexes,index=>keys[index]),expected)
    &&Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data).equals(data)).length,1);
  const proof=rewardPayoutProof(tx,{program:new PublicKey(programId),cycle:addresses.cycle,vault:addresses.vault,manifest,leaf,bitmap:true});
  assert(proof?.finalized&&proof.balanceDeltaVerified&&proof.signature===payment.signature,'Bitmap payout lacks exact vault debit and recipient credit.');
  return{...proof,recipient,paymentAccount:addresses.cycle.toBase58()};
}
