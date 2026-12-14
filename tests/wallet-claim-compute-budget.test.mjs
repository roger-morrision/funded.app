import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import {ComputeBudgetProgram,Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {MintLayout,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {verifyWalletPaidClaim,walletClaimExpiry} from '../server/wallet-paid-claim.mjs';
import {submitPairedClaim} from '../server/paired-token-wallet-claims.mjs';
import {walletClaimAtaRent} from '../server/wallet-claim-ata-rent.mjs';

const wallet=Keypair.generate(),authority=Keypair.generate(),destination=Keypair.generate().publicKey;
const hash=Keypair.generate().publicKey.toBase58();
const mintData=()=>{const data=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,
 supply:1000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);return data;};
const payout=(amount=1234)=>SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:wallet.publicKey,lamports:amount});
const instructions=()=>[payout(),SystemProgram.transfer({fromPubkey:wallet.publicKey,toPubkey:destination,lamports:0})];
const limit=units=>ComputeBudgetProgram.setComputeUnitLimit({units});
const price=microLamports=>ComputeBudgetProgram.setComputeUnitPrice({microLamports});
const prefix=()=>[limit(200000),price(10000)];
const transaction=(items=[...prefix(),...instructions()])=>new Transaction({feePayer:wallet.publicKey,recentBlockhash:hash}).add(...items);
const encode=tx=>tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
function verify(tx=transaction(),expected=instructions()){
 tx.partialSign(wallet);
 return verifyWalletPaidClaim({signedTransaction:encode(tx),instructions:expected,wallet:wallet.publicKey,authority:authority.publicKey});
}
const rpc=(overrides={})=>({isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>1000,
 getFeeForMessage:async()=>({value:12000}),getBalance:async()=>10000000,getMinimumBalanceForRentExemption:async()=>890880,...overrides});

test('bounded Phantom compute prefix and actual wallet message survive authority cosigning',async()=>{
 const approved=transaction();approved.partialSign(wallet);
 const before=approved.serializeMessage(),signature=Buffer.from(approved.signatures[0].signature);
 const tx=verify(approved);
 assert.deepEqual(tx.serializeMessage(),before);assert.deepEqual(tx.signatures[0].signature,signature);
 let quotes=0;
 assert.equal(await walletClaimExpiry(rpc({getFeeForMessage:async message=>{
  quotes++;assert.deepEqual(message.serialize(),before);return {value:12000};
 }}),tx),1151);assert.equal(quotes,1);
 tx.partialSign(authority);
 assert.deepEqual(tx.serializeMessage(),before);assert.deepEqual(tx.signatures[0].signature,signature);
 assert.equal(tx.verifySignatures(),true);assert.equal(tx.instructions.length,4);
});

test('canonical exact approval keeps existing expiry behavior without a new fee RPC',async()=>{
 const tx=verify(transaction(instructions()));
 const connection=rpc({getFeeForMessage:async()=>{throw Error('exact approvals do not add priority fees');}});
 assert.equal(await walletClaimExpiry(connection,tx),1151);
 assert.equal(await walletClaimExpiry(connection,hash),1151);
 assert.equal(await walletClaimExpiry(rpc({isBlockhashValid:async()=>({value:false})}),tx),null);
});

test('original reviewed compute price is also audited and funded from the actual message',async()=>{
 const original=[...prefix(),...instructions()];
 let quotes=0;
 await walletClaimExpiry(rpc({getFeeForMessage:async()=>{quotes++;return {value:12000};}}),verify(transaction(original),original));
 assert.equal(quotes,1);
 const high=[limit(1000000),price(5000001),...instructions()];
 assert.throws(()=>verify(transaction(high),high),e=>e.code==='WALLET_CLAIM_CHANGED');
});

test('signed business amount, recipient, payer, order, data and privileges remain exact',()=>{
 const original=instructions();
 const changed=[
  [payout(1235),original[1]],
  [SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:destination,lamports:1234}),original[1]],
  [...original].reverse(),
  [new TransactionInstruction({...original[0],data:Buffer.concat([original[0].data,Buffer.from([0])])}),original[1]],
  [original[0],new TransactionInstruction({...original[1],keys:original[1].keys.map((key,index)=>({...key,isWritable:index===1?false:key.isWritable}))})],
 ];
 for(const business of changed)assert.throws(()=>verify(transaction([...prefix(),...business])),e=>e.code==='WALLET_CLAIM_CHANGED');
 const otherPayer=transaction();otherPayer.feePayer=authority.publicKey;
 assert.throws(()=>verify(otherPayer),e=>e.code==='WALLET_CLAIM_CHANGED');
});

test('excess, duplicate, unknown, nonleading and malformed budgets are rejected',()=>{
 for(const added of [[limit(1400001)],[price(5000001)],[limit(1),limit(2)],
  [price(1),price(2)],[new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.from([1,0,0,0,0])})],
  [new TransactionInstruction({programId:ComputeBudgetProgram.programId,keys:[],data:Buffer.from([2,1])})]])
  assert.throws(()=>verify(transaction([...added,...instructions()])),e=>e.code==='WALLET_CLAIM_CHANGED');
 assert.throws(()=>verify(transaction([...instructions(),limit(200000)])),e=>e.code==='WALLET_CLAIM_CHANGED');
});

test('claim program, mint, recipient, signer identities and writable privileges stay bound',()=>{
 const program=Keypair.generate().publicKey,mint=Keypair.generate().publicKey;
 const business=new TransactionInstruction({programId:program,keys:[
  {pubkey:authority.publicKey,isSigner:true,isWritable:false},{pubkey:mint,isSigner:false,isWritable:false},
  {pubkey:destination,isSigner:false,isWritable:true}],data:Buffer.from([7,1,2,3])});
 assert.ok(verify(transaction([...prefix(),business]),[business]));
 for(const mutate of [ix=>{ix.programId=SystemProgram.programId;},ix=>{ix.keys[1].pubkey=destination;},
  ix=>{ix.keys[2].pubkey=wallet.publicKey;},ix=>{ix.keys[0].isSigner=false;},ix=>{ix.keys[1].isWritable=true;}]){
  const changed=new TransactionInstruction({programId:program,keys:business.keys.map(key=>({...key})),data:Buffer.from(business.data)});
  mutate(changed);
  assert.throws(()=>verify(transaction([...prefix(),changed]),[business]),e=>e.code==='WALLET_CLAIM_CHANGED');
 }
});

test('signature must cover actual accepted message, with no nonwallet signature supplied',()=>{
 const canonical=transaction(instructions());canonical.partialSign(wallet);
 const tx=transaction();tx.addSignature(wallet.publicKey,canonical.signatures[0].signature);
 assert.throws(()=>verifyWalletPaidClaim({signedTransaction:encode(tx),instructions:instructions(),wallet:wallet.publicKey,authority:authority.publicKey}),e=>e.status===403);
 const signed=transaction();signed.partialSign(wallet,authority);
 assert.throws(()=>verifyWalletPaidClaim({signedTransaction:encode(signed),instructions:instructions(),wallet:wallet.publicKey,authority:authority.publicKey}),e=>e.status===400);
 const third=Keypair.generate(),business=[...instructions(),SystemProgram.transfer({fromPubkey:third.publicKey,toPubkey:wallet.publicKey,lamports:1})];
 const extra=transaction([...prefix(),...business]);extra.partialSign(wallet,third);
 assert.throws(()=>verifyWalletPaidClaim({signedTransaction:encode(extra),instructions:business,wallet:wallet.publicKey,authority:authority.publicKey}),e=>e.status===400);
});

test('oversized packet is rejected before any authority signature',()=>{
 const business=[...instructions(),new TransactionInstruction({programId:SystemProgram.programId,keys:[],data:Buffer.alloc(1100)})];
 const tx=transaction(business),message=tx.serializeMessage();
 const wire=Buffer.concat([Buffer.from([2]),Buffer.from(nacl.sign.detached(message,wallet.secretKey)),Buffer.alloc(64),message]);
 assert.ok(wire.length>1232);
 assert.throws(()=>verifyWalletPaidClaim({signedTransaction:wire.toString('base64'),instructions:business,wallet:wallet.publicKey,authority:authority.publicKey}),e=>e.status===400);
});

test('actual quoted priority fee plus extra rent and protected rent floor are checked',async()=>{
 const tx=verify();
 assert.equal(await walletClaimExpiry(rpc({getBalance:async()=>902980}),tx,{extraLamports:100n}),1151);
 await assert.rejects(walletClaimExpiry(rpc({getBalance:async()=>902979}),tx,{extraLamports:100n}),e=>e.code==='WALLET_FEE_FUNDS_REQUIRED'&&e.minimumTopUpLamports==='1');
});

test('priority-only extra rent is freshly checked and unavailable rent fails closed',async()=>{
 let reads=0;
 const extraRent=async()=>{reads++;return 2039280;};
 assert.equal(await walletClaimExpiry(rpc(),verify(transaction(instructions())),{extraRent}),1151);assert.equal(reads,0);
 await assert.rejects(walletClaimExpiry(rpc({getBalance:async()=>902880}),verify(),{extraRent}),e=>e.minimumTopUpLamports==='2039280');
 assert.equal(reads,1);
 for(const value of [null,-1,1.5,Number.MAX_SAFE_INTEGER+1])
  await assert.rejects(walletClaimExpiry(rpc(),verify(),{extraRent:async()=>value}));
});

test('paired submit protects missing wallet ATA rent before authority signing, but X keeper rent is separate',async()=>{
 const mint=Keypair.generate().publicKey;
 for(const owner of [wallet.publicKey,destination]){
  const ata=getAssociatedTokenAddressSync(mint,owner,true,TOKEN_PROGRAM_ID);
  const tx=transaction();tx.partialSign(wallet);
  let signs=0,sends=0,ataReads=0;
  const connection=rpc({getBalance:async()=>902880,
   getAccountInfo:async(address,commitment)=>{if(commitment==='confirmed'){
    if(address.equals(mint))return {owner:TOKEN_PROGRAM_ID,data:mintData()};ataReads++;return null;
   }throw Error('proof boundary');},
   getMinimumBalanceForRentExemption:async size=>size?2039280:890880,
   getTokenAccountBalance:async()=>{throw Error('proof boundary');},sendRawTransaction:async()=>{sends++;}});
  await assert.rejects(submitPairedClaim({connection,keeper:authority,wallet:wallet.publicKey,
   built:{instructions:instructions(),owner,destination:ata,quoteMint:mint,tokenProgram:TOKEN_PROGRAM_ID,ledgerAddress:destination},signedTransaction:encode(tx),
   sign:async()=>{signs++;}}),owner.equals(wallet.publicKey)?e=>e.code==='WALLET_FEE_FUNDS_REQUIRED':e=>e.code==='PAIRED_CLAIM_ARCHIVE_UNAVAILABLE');
  assert.equal(ataReads,owner.equals(wallet.publicKey)?1:0);assert.equal(signs,0);assert.equal(sends,0);
 }
});

test('priority ATA allocation derives legacy165 and extension-free Token2022 ImmutableOwner170, rejecting unsupported context',async()=>{
 const mint=Keypair.generate().publicKey;
 for(const [tokenProgram,size] of [[TOKEN_PROGRAM_ID,165],[TOKEN_2022_PROGRAM_ID,170]]){
  const ata=getAssociatedTokenAddressSync(mint,wallet.publicKey,true,tokenProgram),info={owner:tokenProgram,data:mintData()};
  const connection={getAccountInfo:async address=>address.equals(mint)?info:null,
   getMinimumBalanceForRentExemption:async bytes=>{assert.equal(bytes,size);return bytes*6960+890880;}};
  const args={connection,mint,owner:wallet.publicKey,destination:ata,tokenProgram};
  assert.equal(await walletClaimAtaRent(args),size*6960+890880);
  await assert.rejects(walletClaimAtaRent({...args,destination}));
  await assert.rejects(walletClaimAtaRent({...args,tokenProgram:destination}));
  info.owner=SystemProgram.programId;await assert.rejects(walletClaimAtaRent(args));info.owner=tokenProgram;
  const extended=Buffer.alloc(170);info.data.copy(extended);extended[165]=1;info.data=extended;
  await assert.rejects(walletClaimAtaRent(args));
 }
});

test('unknown or unsafe actual fee, balance, rent and extra debit fail closed',async()=>{
 for(const value of [null,0,-1,1.5,Number.MAX_SAFE_INTEGER+1])
  await assert.rejects(walletClaimExpiry(rpc({getFeeForMessage:async()=>({value})}),verify()));
 for(const key of ['getBalance','getMinimumBalanceForRentExemption'])for(const value of [null,-1,1.5,Number.MAX_SAFE_INTEGER+1])
  await assert.rejects(walletClaimExpiry(rpc({[key]:async()=>value}),verify()));
 for(const extraLamports of [-1n,NaN,1.5])await assert.rejects(walletClaimExpiry(rpc(),verify(),{extraLamports}));
 await assert.rejects(walletClaimExpiry(rpc({getFeeForMessage:async()=>{throw Error('RPC unavailable');}}),verify()));
});

test('mutating a verified priority message or using an unverified transaction cannot bypass the fee gate',async()=>{
 const tx=verify();tx.instructions.shift();
 await assert.rejects(walletClaimExpiry(rpc(),tx));
 await assert.rejects(walletClaimExpiry(rpc(),transaction()));
 const changed=verify();
 await assert.rejects(walletClaimExpiry(rpc({getFeeForMessage:async()=>{changed.recentBlockhash=Keypair.generate().publicKey.toBase58();return {value:12000};}}),changed));
});
