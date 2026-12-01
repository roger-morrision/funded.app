import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram,Transaction,TransactionMessage,ComputeBudgetProgram} from '@solana/web3.js';
import {classifyLaunchMessageChange} from '../../launch-message-diagnostics.js';

const payer=Keypair.fromSeed(new Uint8Array(32).fill(71)).publicKey;
const recipient=Keypair.fromSeed(new Uint8Array(32).fill(72)).publicKey;
const hash=Keypair.fromSeed(new Uint8Array(32).fill(73)).publicKey.toBase58();
const fresh=Keypair.fromSeed(new Uint8Array(32).fill(74)).publicKey.toBase58();
const transfer=(lamports=1)=>SystemProgram.transfer({fromPubkey:payer,toPubkey:recipient,lamports});
function message({v0=false,blockhash=hash,instructions=[transfer()]}={}){
  return v0?new TransactionMessage({payerKey:payer,recentBlockhash:blockhash,instructions}).compileToV0Message().serialize()
    :new Transaction({feePayer:payer,recentBlockhash:blockhash}).add(...instructions).serializeMessage();
}
for(const v0 of [false,true]){
  test(`${v0?'v0':'legacy'} diagnostics separate blockhash-only changes from business changes`,()=>{
    const result=classifyLaunchMessageChange(message({v0}),message({v0,blockhash:fresh}));
    assert.equal(result.blockhashChanged,true);assert.equal(result.businessInstructionsChanged,false);
    assert.equal(result.staticAccountKeysChanged,false);assert.equal(result.versionChanged,false);
  });
  test(`${v0?'v0':'legacy'} diagnostics identify a compute prefix without exposing its data`,()=>{
    const result=classifyLaunchMessageChange(message({v0}),message({v0,instructions:[ComputeBudgetProgram.setComputeUnitPrice({microLamports:12345}),transfer()]}));
    assert.equal(result.computeBudgetPrefixAdded,true);assert.equal(result.businessInstructionsChanged,false);
    assert.equal(result.blockhashChanged,false);assert.equal(result.exactMessageChanged,true);
    const serialized=JSON.stringify(result);for(const secret of [String(payer),String(recipient),hash,'12345'])assert.equal(serialized.includes(secret),false);
  });
  test(`${v0?'v0':'legacy'} changed business amount and destination are identified`,()=>{
    const result=classifyLaunchMessageChange(message({v0}),message({v0,instructions:[transfer(2)]}));
    assert.equal(result.businessInstructionsChanged,true);assert.equal(result.instructionDataChanged,true);
    const redirected=classifyLaunchMessageChange(message({v0}),message({v0,instructions:[SystemProgram.transfer({fromPubkey:payer,toPubkey:payer,lamports:1})]}));
    assert.equal(redirected.businessInstructionsChanged,true);assert.equal(redirected.instructionAccountsChanged,true);
  });
  test(`${v0?'v0':'legacy'} identical messages remain exact`,()=>{
    const result=classifyLaunchMessageChange(message({v0}),message({v0}));
    assert.equal(result.exactMessageChanged,false);assert.equal(result.businessInstructionsChanged,false);
  });
}
test('malformed bytes return only a bounded failure classification',()=>{
  assert.deepEqual(classifyLaunchMessageChange(new Uint8Array([255]),message()),{parseable:false,exactMessageChanged:true});
});
