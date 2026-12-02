import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,SystemProgram,TransactionInstruction,TransactionMessage,PublicKey} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {cosignLaunchRouter} from '../../server/launch-router-cosign.mjs';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {protocolGrossUnits} from '../../mint-router-v3.js';

const disc=createHash('sha256').update('global:initialize_protected_mint_v3').digest().subarray(0,8);
function setup(mutate={}) {
  const authority=Keypair.generate(),creator=Keypair.generate(),mint=Keypair.generate(),program=Keypair.generate().publicKey;
  const units=mutate.units||protocolGrossUnits(PROTOCOL_FEE_SPLIT);
  const data=Buffer.alloc(44);disc.copy(data);
  units.forEach((value,index)=>data.writeUInt32LE(value,8+index*4));
  [8_000_000,0,0].forEach((value,index)=>data.writeUInt32LE(value,32+index*4));
  const meta=(pubkey,isSigner=false,isWritable=false)=>({pubkey,isSigner,isWritable});
  const init=new TransactionInstruction({programId:program,data,keys:[meta(authority.publicKey,true),meta(creator.publicKey,true,true),
    meta(mint.publicKey,true),meta(Keypair.generate().publicKey),meta(Keypair.generate().publicKey,false,true),
    meta(Keypair.generate().publicKey,false,true),meta(SystemProgram.programId)]});
  const extra=mutate.extra?[mutate.extra(authority.publicKey)]:[];
  const message=new TransactionMessage({payerKey:creator.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58(),
    instructions:[init,...extra]}).compileToLegacyMessage().serialize();
  return {authority,mint,program,message:Buffer.from(message).toString('base64')};
}
const run=(s,overrides={})=>cosignLaunchRouter({messageBase64:s.message,mint:s.mint.publicKey.toBase58(),programId:s.program.toBase58(),
  protocolSplit:PROTOCOL_FEE_SPLIT,signer:s.authority,...overrides});

test('the server co-signs the reviewed router initialization',async()=>{
  const s=setup(),result=await run(s);
  assert.ok(nacl.sign.detached.verify(Buffer.from(s.message,'base64'),Buffer.from(result.signature,'base64'),s.authority.publicKey.toBytes()));
});
test('the server refuses altered protocol units, wrong mint, extra authority use and wrong program',async()=>{
  const units=protocolGrossUnits(PROTOCOL_FEE_SPLIT).map((value,index)=>index===0?value+1:value);
  await assert.rejects(run(setup({units})),/protocol units/);
  const s=setup();
  await assert.rejects(run(s,{mint:Keypair.generate().publicKey.toBase58()}),/accounts do not match/);
  await assert.rejects(run(s,{programId:Keypair.generate().publicKey.toBase58()}),/configured router program/);
  const drain=setup({extra:authority=>SystemProgram.transfer({fromPubkey:authority,toPubkey:Keypair.generate().publicKey,lamports:1})});
  await assert.rejects(run(drain),/exactly one instruction/);
  const other=setup();
  await assert.rejects(run(other,{signer:Keypair.generate()}),/not a required non-payer signer/);
});
