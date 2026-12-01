import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {buildAtomicLaunchInstruction,decodeAtomicLaunchInstruction} from '../../atomic-launch.js';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
function fixture(){
  const initializeInstruction=buildAgencyMintV3InitializeInstruction({programId:key(1),mint:key(2),creator:key(3),authority:key(4),
    shares:{creatorWalletPercent:50,holderAirdropPercent:20,solClaimPercent:10},selectedAgents:newLaunchAgencySelection(),configRevision:'4'}).instruction;
  const router=initializeInstruction.keys[5].pubkey;
  const create=new TransactionInstruction({programId:PUMP_PROGRAM_ID,keys:[{pubkey:key(2),isSigner:true,isWritable:true},{pubkey:key(3),isSigner:true,isWritable:true},{pubkey:router,isSigner:false,isWritable:false}],
    data:Buffer.concat([Buffer.from('d6904cec5f8b31b4','hex'),Buffer.from('qa token'),router.toBuffer(),Buffer.from('qa metadata')])});
  return{initializeInstruction,instructions:[create,SystemProgram.transfer({fromPubkey:key(3),toPubkey:key(5),lamports:20_000_000})],intentHash:'a'.repeat(64)};
}
const description=ix=>({program:String(ix.programId),keys:ix.keys.map(x=>[String(x.pubkey),x.isSigner,x.isWritable]),data:ix.data.toString('hex')});
test('atomic launch codec round-trips initializer, exact CPI privileges and committed intent',()=>{
  const input=fixture(),built=buildAtomicLaunchInstruction(input),decoded=decodeAtomicLaunchInstruction(built);
  assert.equal(decoded.intentHash,input.intentHash);assert.equal(decoded.configRevision,'4');
  assert.deepEqual(description(decoded.initializeInstruction),description(input.initializeInstruction));
  assert.deepEqual(decoded.instructions.map(description),input.instructions.map(description));
});
test('atomic launch codec rejects trailing bytes, unknown formats, and privilege escalation',()=>{
  const built=buildAtomicLaunchInstruction(fixture());
  for(const mutate of [data=>Buffer.concat([data,Buffer.from([0])]),data=>{data[0]^=1;return data;},data=>{data[60]|=128;return data;}]){
    assert.throws(()=>decodeAtomicLaunchInstruction({...built,data:mutate(Buffer.from(built.data))}));
  }
});
test('atomic launch requires a Pump creation first and refuses unrelated CPI programs',()=>{
  const input=fixture();assert.throws(()=>buildAtomicLaunchInstruction({...input,instructions:input.instructions.slice(1)}));
  const bad=new TransactionInstruction({programId:key(9),keys:[],data:Buffer.from([1])});
  assert.throws(()=>buildAtomicLaunchInstruction({...input,instructions:[...input.instructions,bad]}));
});
test('atomic launch data dictionary preserves literal bytes that resemble tags and account keys',()=>{
  const input=fixture();input.instructions[0].data=Buffer.concat([input.instructions[0].data,Buffer.from(Array.from({length:255},(_,i)=>i))]);
  const decoded=decodeAtomicLaunchInstruction(buildAtomicLaunchInstruction(input));
  assert.deepEqual(decoded.instructions[0].data,input.instructions[0].data);
});
