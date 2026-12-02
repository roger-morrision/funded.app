import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PublicKey,MessageV0} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {dailyBonusTradeRows} from '../../server/daily-bonus-evidence.mjs';

function receipt(file='bonus-atomic-prefix-receipt.json'){
  const tx=JSON.parse(fs.readFileSync(new URL(`../fixtures/${file}`,import.meta.url)));
  const msg=tx.transaction.message;
  tx.transaction.message=new MessageV0({...msg,staticAccountKeys:msg.staticAccountKeys.map(k=>new PublicKey(k)),
    compiledInstructions:msg.compiledInstructions.map(ix=>({...ix,data:Uint8Array.from(ix.data.data||Object.values(ix.data))})),
    addressTableLookups:msg.addressTableLookups.map(l=>({...l,accountKey:new PublicKey(l.accountKey)}))});
  tx.meta.loadedAddresses=Object.fromEntries(Object.entries(tx.meta.loadedAddresses).map(([k,v])=>[k,v.map(x=>new PublicKey(x))]));
  return tx;
}
const mint=new PublicKey('9sCiAoiT8kxjQ9AQCAmadGbeHQ3xaZjVhzbUxR1R7ssF');
const read=tx=>dailyBonusTradeRows(tx,{signature:tx.transaction.signatures[0],slot:tx.slot,blockTime:tx.blockTime},mint,null,null);

test('atomic launch bonus preserves an exactly verified completed Pump trade before later escrow log truncation',()=>{
  const rows=read(receipt());
  assert.equal(rows.length,1);assert.equal(rows[0].amountLamports,'19117660');
  assert.equal(rows[0].wallet,'2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP');
  assert.equal(rows[0].logIndex,107);assert.equal(rows[0].finalized,true);
});

for(const [name,mutate] of [
  ['missing CPI metadata',tx=>{delete tx.meta.innerInstructions;}],
  ['missing observed market CPI entry',tx=>{tx.meta.innerInstructions[0].instructions.splice(23,1);}],
  ['invalid CPI stack depth',tx=>{tx.meta.innerInstructions[0].instructions[0].stackHeight=4;}],
  ['changed signed atomic payload',tx=>{tx.transaction.message.compiledInstructions[1].data.at(-1);tx.transaction.message.compiledInstructions[1].data[100]^=1;}],
  ['unobserved market call',tx=>{const keys=tx.transaction.message.getAccountKeys({accountKeysFromLookups:tx.meta.loadedAddresses});
    let index=0;while(!keys.get(index).equals(PUMP_PROGRAM_ID))index++;
    tx.meta.innerInstructions[0].instructions.at(-2).programIdIndex=index;}],
  ['unfinished market invocation',tx=>{tx.meta.logMessages=tx.meta.logMessages.slice(0,110).concat('Log truncated');}],
  ['missing declared suffix instruction',tx=>{tx.meta.innerInstructions[0].instructions.pop();}],
  ['unknown suffix capability',tx=>{tx.meta.innerInstructions[0].instructions.at(-2).programIdIndex=0;}],
  ['failed transaction',tx=>{tx.meta.err={InstructionError:[1,'failed']};}],
])test(`atomic bonus prefix rejects ${name}`,()=>{const tx=receipt();mutate(tx);assert.throws(()=>read(tx));});

const pairedMint=new PublicKey('2ufEtcM8hX8knuU35RVCpBL6tqUp4QcApkLcRa3fN4qa');
const readPaired=tx=>dailyBonusTradeRows(tx,{signature:tx.transaction.signatures[0],slot:tx.slot,blockTime:tx.blockTime},
  pairedMint,null,null,new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'));
test('completed paired launch trades survive truncation after the last market root',()=>{
  const rows=readPaired(receipt('bonus-paired-prefix-receipt.json'));
  assert.equal(rows.length,1);assert.equal(rows[0].amountRaw,'123452');assert.equal(rows[0].amountLamports,undefined);
});
test('paired top-level prefix rejects a suffix capable of another market invocation',()=>{
  const tx=receipt('bonus-paired-prefix-receipt.json'),message=tx.transaction.message;
  const keys=message.getAccountKeys({accountKeysFromLookups:tx.meta.loadedAddresses});let index=0;
  while(!keys.get(index).equals(PUMP_PROGRAM_ID))index++;
  message.compiledInstructions.at(-1).accountKeyIndexes.push(index);
  assert.throws(()=>readPaired(tx));
});
test('paired top-level prefix rejects an unfinished market root',()=>{
  const tx=receipt('bonus-paired-prefix-receipt.json');tx.meta.logMessages=tx.meta.logMessages.slice(0,142);
  assert.throws(()=>readPaired(tx));
});
test('paired prefix discards any apparent trade log appended after the truncation marker',()=>{
  const tx=receipt('bonus-paired-prefix-receipt.json');
  tx.meta.logMessages.push(`Program ${PUMP_PROGRAM_ID} invoke [1]`,tx.meta.logMessages[137],`Program ${PUMP_PROGRAM_ID} success`);
  assert.equal(readPaired(tx).length,1);
});
