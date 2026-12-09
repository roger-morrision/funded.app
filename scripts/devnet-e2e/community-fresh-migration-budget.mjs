import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {ComputeBudgetProgram} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
export const FRESH_MIGRATION_PRICE_POLICY='zero-price-preserve-limit-v1';
const migrate=createHash('sha256').update('global:migrate_v2').digest().subarray(0,8);
// Selected fresh QA only, before any wallet signature. Never change the limit,
// migrate data/accounts or order; only the explicit priority price is normalized.
export function normalizeFreshMigrationInstructions(instructions){
 assert(Array.isArray(instructions)&&instructions.length>=2);const prefix=[],business=[];let limit=false,price=false;
 for(const ix of instructions){
  if(!ix.programId.equals(ComputeBudgetProgram.programId)){business.push(ix);continue;}
  assert(business.length===0&&ix.keys.length===0,'Compute budget must be an unambiguous prefix before the original migration.');
  const bytes=Buffer.from(ix.data);
  if(bytes[0]===2){assert(!limit&&bytes.length===5,'Duplicate or malformed compute unit limit.');const units=bytes.readUInt32LE(1);assert(units>0&&units<=1400000);limit=true;prefix.push(ix);}
  else if(bytes[0]===3){assert(!price&&bytes.length===9,'Duplicate or malformed priority price.');price=true;prefix.push(ComputeBudgetProgram.setComputeUnitPrice({microLamports:0}));}
  else assert.fail('Unknown compute budget prefix is not permitted in the fresh QA migration.');
 }
 assert(limit&&business.length===1&&business[0].programId.equals(PUMP_PROGRAM_ID)&&Buffer.from(business[0].data).subarray(0,8).equals(migrate),'Only the original Pump migrate_v2 business instruction and explicit preserved limit are permitted.');
 if(!price)prefix.push(ComputeBudgetProgram.setComputeUnitPrice({microLamports:0}));
 return[...prefix,...business];
}
