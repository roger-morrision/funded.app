import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {PUMP_PROGRAM_ID,getPumpProgram,creatorVaultPda} from '@pump-fun/pump-sdk';
import {PUMP_AMM_PROGRAM_ID,PUMP_AMM_SDK} from '@pump-fun/pump-swap-sdk';
import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {buildMintCreatorFeeCollectionInstructions} from '../../server/pump-fee-collection.mjs';
const router=new PublicKey(new Uint8Array(32).fill(17)),keeper=new PublicKey(new Uint8Array(32).fill(18));
const geometry=ix=>({program:String(ix.programId),data:ix.data.toString('hex'),keys:ix.keys.map(k=>[String(k.pubkey),k.isSigner,k.isWritable])});
const pumpCollect=()=>getPumpProgram(null).methods.collectCreatorFeeV2().accountsPartial({creator:router,
  quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,creatorVault:creatorVaultPda(router)}).instruction();

test('native creator fee collection selects the Pump instruction without an unrelated ATA prelude',async()=>{
  for(const missing of [false,true]){
    const connection={getMultipleAccountsInfo:async()=>{throw Error('Online SDK array ordering must not select the collection');},
      getTokenAccountBalance:async()=>{if(missing)throw Error('could not find account');return {value:{amount:'0'}};}};
    const result=await buildMintCreatorFeeCollectionInstructions({connection,router,keeper});
    assert.equal(result.instructions.length,1);assert(result.instructions[0].programId.equals(PUMP_PROGRAM_ID));
    assert.deepEqual(geometry(result.instructions[0]),geometry(await pumpCollect()));assert.equal(result.ammAccruedLamports,'0');
  }
});

test('migrated creator fees transfer to Pump before exactly one native collection',async()=>{
  const result=await buildMintCreatorFeeCollectionInstructions({connection:{getTokenAccountBalance:async()=>({value:{amount:'123456'}})},router,keeper});
  assert.equal(result.instructions.length,2);assert(result.instructions[0].programId.equals(PUMP_AMM_PROGRAM_ID));
  const transfer=await PUMP_AMM_SDK.transferCreatorFeesToPumpV2Instruction({payer:keeper,coinCreator:router,quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID});
  assert.deepEqual(geometry(result.instructions[0]),geometry(transfer));
  assert.deepEqual(geometry(result.instructions[1]),geometry(await pumpCollect()));assert.equal(result.ammAccruedLamports,'123456');
});

test('unavailable AMM balance cannot silently become a zero-fee collection',async()=>{
  await assert.rejects(buildMintCreatorFeeCollectionInstructions({connection:{getTokenAccountBalance:async()=>{throw Error('RPC 503 unavailable');}},router,keeper}),/503/);
});
