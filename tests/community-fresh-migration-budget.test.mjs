import test from 'node:test';import assert from 'node:assert/strict';
import {ComputeBudgetProgram,Keypair,Transaction,TransactionInstruction} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';import {createHash} from 'node:crypto';
const api=await import('../scripts/devnet-e2e/community-fresh-migration-budget.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
const business=()=>new TransactionInstruction({programId:PUMP_PROGRAM_ID,keys:[{pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:true}],data:createHash('sha256').update('global:migrate_v2').digest().subarray(0,8)});
const fee=instructions=>{const limit=instructions.find(ix=>ix.programId.equals(ComputeBudgetProgram.programId)&&ix.data[0]===2).data.readUInt32LE(1),price=instructions.find(ix=>ix.programId.equals(ComputeBudgetProgram.programId)&&ix.data[0]===3)?.data.readBigUInt64LE(1)||0n;return 5000n+(BigInt(limit)*price+999999n)/1000000n;};
test('fresh migration replaces only priority price while preserving the required compute limit and exact business instruction',()=>{
 assert.equal(typeof api.normalizeFreshMigrationInstructions,'function');const ix=business(),limit=ComputeBudgetProgram.setComputeUnitLimit({units:1400000}),price=ComputeBudgetProgram.setComputeUnitPrice({microLamports:100000}),original=[limit,price,ix],normalized=api.normalizeFreshMigrationInstructions(original);
 assert.equal(fee(original),145000n);assert.equal(fee(normalized),5000n);assert(fee(normalized)<=10000n);assert.strictEqual(normalized[0],limit);assert.strictEqual(normalized.at(-1),ix);assert.equal(normalized[1].data.readBigUInt64LE(1),0n);assert.equal(price.data.readBigUInt64LE(1),100000n);assert.deepEqual(normalized.at(-1).keys,ix.keys);assert(normalized.at(-1).data.equals(ix.data));
 const tx=new Transaction({feePayer:Keypair.generate().publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(...normalized);assert.equal(tx.signatures.length,0);
});
test('fresh migration rejects duplicate unknown malformed or late compute budget instructions without altering business order',()=>{
 assert.equal(typeof api.normalizeFreshMigrationInstructions,'function');const ix=business(),limit=ComputeBudgetProgram.setComputeUnitLimit({units:1000000}),price=ComputeBudgetProgram.setComputeUnitPrice({microLamports:100000});
 for(const instructions of [[limit,limit,ix],[limit,price,price,ix],[ComputeBudgetProgram.requestHeapFrame({bytes:32768}),limit,ix],[limit,ix,price],[ix],[limit,new TransactionInstruction({programId:PUMP_PROGRAM_ID,keys:[],data:Buffer.alloc(8)})],[limit,ix,ix],[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.from([2])}),ix]])assert.throws(()=>api.normalizeFreshMigrationInstructions(instructions));
 const normalized=api.normalizeFreshMigrationInstructions([limit,ix]);assert.equal(normalized[0].data.readUInt32LE(1),1000000);assert.equal(fee(normalized),5000n);
});
