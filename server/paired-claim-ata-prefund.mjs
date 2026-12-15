// A positive account balance alone cannot distinguish a retained token account
// from a System-owned address. Only the fixed ATA program's creation CPIs can.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,createInitializeAccount3Instruction,
 createInitializeImmutableOwnerInstruction,ExtensionType,TokenInstruction} from '@solana/spl-token';
import bs58 from 'bs58';

export function requirePairedAtaPrefund({transaction,meta,intent,phase,item,pre,post}){
 const key=s=>new PublicKey(s),address=key(item.address),payer=key(item.payer);
 const mint=key(intent.quoteMint),owner=key(phase==='payout'?intent.wallet:intent.addresses.recipientOwner);
 const program=key(intent.tokenProgram),minimum=BigInt(item.lamports);
 const deposit=minimum>pre?minimum-pre:0n;
 assert(pre>0n&&post===pre+deposit,'Paired ATA top-up differs from exact rent.');
 const message=transaction.compileMessage(),index=k=>{
  const n=message.accountKeys.findIndex(a=>a.equals(k));assert(n>=0);return n;
 };
 const compile=ix=>({programIdIndex:index(ix.programId),accounts:ix.keys.map(k=>index(k.pubkey)),data:bs58.encode(ix.data)});
 const expected=compile(createAssociatedTokenAccountIdempotentInstruction(payer,address,owner,mint,program));
 const outer=message.instructions.findIndex(ix=>isDeepStrictEqual(ix,expected));
 assert(outer>=0&&message.instructions.filter(ix=>ix.programIdIndex===expected.programIdIndex).length===1,'Expected one fixed paired ATA instruction.');
 assert(Array.isArray(meta.innerInstructions),'Native paired ATA creation records required.');
 const groups=meta.innerInstructions.filter(g=>g.index===outer);
 assert(groups.length===1&&Array.isArray(groups[0].instructions),'Expected one paired ATA inner instruction group.');
 const instructions=groups[0].instructions;
 // Match raw compiled instructions in order, including token initialization.
 // The allocation owner is the token program, while InitializeAccount3 names
 // the receiving wallet (or the reward vault for X funding).
 const wanted=[
  {programIdIndex:index(program),accounts:[index(mint)],
   data:bs58.encode(Buffer.from([TokenInstruction.GetAccountDataSize,ExtensionType.ImmutableOwner,0]))},
  ...(deposit?[compile(SystemProgram.transfer({fromPubkey:payer,toPubkey:address,lamports:deposit}))]:[]),
  compile(SystemProgram.allocate({accountPubkey:address,space:item.space})),
  compile(SystemProgram.assign({accountPubkey:address,programId:program})),
  compile(createInitializeImmutableOwnerInstruction(address,program)),
  compile(createInitializeAccount3Instruction(address,mint,owner,program))
 ];
 assert.equal(instructions.length,wanted.length);
 for(let n=0;n<wanted.length;n++){
  const {stackHeight,...raw}=instructions[n];
  assert(stackHeight===undefined||stackHeight===2,'Unexpected nested paired ATA instruction.');
  assert.deepEqual(raw,wanted[n],'Native paired ATA instruction differs.');
 }
 return deposit;
}
