import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction,TransactionInstruction,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,AccountLayout,MintLayout,getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction} from '@solana/spl-token';
import {preparePacketSafeTrade,tradePacketBytes} from '../trade-account-setup.js';
import bs58 from 'bs58';
const key=()=>Keypair.generate().publicKey;
function fixture(){
 const wallet=Keypair.generate(),mint=key(),other=key(),blockhash=String(key()),atas=[wallet.publicKey,other].map(owner=>getAssociatedTokenAddressSync(mint,owner));
 const creates=[wallet.publicKey,other].map((owner,i)=>createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey,atas[i],owner,mint));
 const swap=new TransactionInstruction({programId:key(),keys:Array.from({length:23},()=>({pubkey:key(),isSigner:false,isWritable:true})),data:Buffer.alloc(130)});
 const trade={user:wallet.publicKey,mint:key(),side:'buy',inputAmount:0.2,slippagePercent:1,quoteMint:String(mint),quoteDecimals:6,
  instructions:[...creates,swap],feePolicy:{tradeReferralQuote:{id:'old',expiresAt:new Date(Date.now()+120000).toISOString()}}};
 const accounts=new Map(),store=new Map(),sent=[],signed=[],saved=[];let refreshes=0,failSend=false;
 const mintData=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mintData);
 accounts.set(String(mint),{owner:TOKEN_PROGRAM_ID,data:mintData});
 function account(index){const data=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint,owner:[wallet.publicKey,other][index],amount:0n,delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);return {owner:TOKEN_PROGRAM_ID,data};}
 const connection={getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:100}),getMultipleAccountsInfo:async keys=>keys.map(k=>accounts.get(String(k))||null),
  getMinimumBalanceForRentExemption:async()=>2039280,getBalance:async()=>20000000,getFeeForMessage:async()=>({value:5000}),
  sendRawTransaction:async wire=>{sent.push(wire);if(failSend)throw Error('network interrupted');creates.forEach((_,i)=>accounts.set(String(atas[i]),account(i)));return String((await import('bs58')).default.encode(Transaction.from(wire).signature));},
  getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null,slot:9}]}),
  getTransaction:async()=>{const tx=Transaction.from(sent.at(-1)),message=tx.compileMessage(),balances=message.accountKeys.map(()=>1000000);
   return {slot:9,meta:{err:null,fee:5000,preBalances:balances,postBalances:[...balances]},transaction:{message,signatures:tx.signatures.map(row=>bs58.encode(row.signature))}};}};
 const input={connection,provider:{signTransaction:async tx=>{signed.push(tx);tx.partialSign(wallet);return tx;}},trade,
  refreshTrade:async()=>{refreshes++;return {...trade,instructions:[...trade.instructions],feePolicy:{tradeReferralQuote:{id:'fresh',expiresAt:new Date(Date.now()+120000).toISOString()}}};},
  assertWalletCurrent:()=>{},onStatus:()=>{},setupStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},onSetupPrepared:async row=>saved.push(row)};
 return {input,wallet,accounts,atas,account,creates,swap,trade,signed,sent,saved,get refreshes(){return refreshes;},failSend:()=>{failSend=true;}};
}
test('oversized paired packet creates canonical accounts separately then refreshes quote and keeps swap atomic',async()=>{
 const f=fixture();assert(tradePacketBytes(f.trade.instructions,f.trade.user)>1232);
 const result=await preparePacketSafeTrade(f.input);
 assert.equal(result,f.trade);assert.equal(f.refreshes,1);assert.equal(f.signed.length,1);assert.equal(f.sent.length,1);
 assert.equal(f.signed[0].instructions.length,2);assert(f.signed[0].instructions.every(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
 assert.equal(result.feePolicy.tradeReferralQuote.id,'fresh');assert.deepEqual(result.instructions,[f.swap]);
 assert(tradePacketBytes(result.instructions,result.user)<=1232);assert(f.saved[0].transactionBase64);assert.equal(f.saved[0].state,'pending');
});
test('normal packet remains identical without setup or account reads',async()=>{
 const f=fixture();f.trade.instructions=[SystemProgram.transfer({fromPubkey:f.trade.user,toPubkey:key(),lamports:1})];
 f.input.connection.getMultipleAccountsInfo=()=>{throw Error('unnecessary read');};
 assert.equal(await preparePacketSafeTrade(f.input),f.trade);assert.equal(f.signed.length,0);assert.equal(f.refreshes,0);
});
test('noncanonical ATA instruction and mutable token identity fail before trade approval',async()=>{
 const bad=fixture();bad.creates[0].keys[1].pubkey=key();await assert.rejects(preparePacketSafeTrade(bad.input),/canonical/);assert.equal(bad.sent.length,0);
 const changed=fixture(),refresh=changed.input.refreshTrade;changed.input.refreshTrade=async()=>{const wrong=changed.account(0);wrong.owner=key();changed.accounts.set(String(changed.atas[0]),wrong);return refresh();};
 await assert.rejects(preparePacketSafeTrade(changed.input),/token account|owner|program/i);assert.equal(changed.signed.length,1);
});
test('uncertain setup retains original exact wire and blocks replacement signing',async()=>{
 const f=fixture();f.failSend();await assert.rejects(preparePacketSafeTrade(f.input),/setup.*signature|setup.*uncertain/i);
 const saved=f.saved[0];assert(saved.signature&&saved.transactionBase64);assert.equal(f.signed.length,1);
 f.input.connection.getSignatureStatuses=async()=>({value:[null]});
 await assert.rejects(preparePacketSafeTrade(f.input),/setup.*signature|setup.*uncertain/i);assert.equal(f.signed.length,1);assert.equal(f.sent.length,1);
});
test('validated existing accounts avoid setup signing but still refresh oversized trade',async()=>{
 const f=fixture();f.atas.forEach((ata,i)=>f.accounts.set(String(ata),f.account(i)));
 await preparePacketSafeTrade(f.input);assert.equal(f.signed.length,0);assert.equal(f.sent.length,0);assert.equal(f.refreshes,1);
});
test('wrong stored token mint/owner, frozen account and wrong mint program fail before signing',async()=>{
 for(const mutate of [buffer=>buffer.fill(0,0,32),buffer=>buffer.fill(0,32,64),buffer=>{buffer[108]=2;}]){
  const f=fixture(),info=f.account(0);mutate(info.data);f.accounts.set(String(f.atas[0]),info);
  await assert.rejects(preparePacketSafeTrade(f.input));assert.equal(f.signed.length,0);
 }
 const f=fixture();f.accounts.get(f.trade.quoteMint).owner=key();await assert.rejects(preparePacketSafeTrade(f.input),/mint owner/);assert.equal(f.signed.length,0);
});
test('changed wallet setup message, insufficient rent and failed journal persist never broadcast',async()=>{
 const changed=fixture();changed.input.provider.signTransaction=async tx=>{tx.instructions[0].keys[2].pubkey=key();tx.partialSign(changed.wallet);return tx;};
 await assert.rejects(preparePacketSafeTrade(changed.input),/Wallet changed the reviewed account setup/);assert.equal(changed.sent.length,0);
 const low=fixture();low.input.connection.getBalance=async()=>0;await assert.rejects(preparePacketSafeTrade(low.input),/Insufficient SOL/);assert.equal(low.signed.length,0);
 const disk=fixture();disk.input.setupStorage.setItem=()=>{throw Error('disk full');};await assert.rejects(preparePacketSafeTrade(disk.input),/disk full/);assert.equal(disk.sent.length,0);
});
test('wallet switch after setup signing prevents broadcast and pending journal blocks another approval',async()=>{
 const f=fixture();let guards=0;f.input.assertWalletCurrent=()=>{if(++guards===2)throw Error('Wallet changed');};
 await assert.rejects(preparePacketSafeTrade(f.input),/Wallet changed/);assert.equal(f.sent.length,0);
});
test('finalized original setup recovery continues without replacement setup signature',async()=>{
 const f=fixture();f.failSend();await assert.rejects(preparePacketSafeTrade(f.input));
 f.atas.forEach((ata,i)=>f.accounts.set(String(ata),f.account(i)));
 await preparePacketSafeTrade(f.input);assert.equal(f.signed.length,1);assert.equal(f.sent.length,1);assert.equal(f.refreshes,1);
});
test('original setup stays pending for wrong landed signatures, slot, missing metadata or unsafe balances',async()=>{
 const mutations=[raw=>{raw.transaction.signatures[0]='2'.repeat(88);},raw=>{raw.transaction.signatures=[];},
  raw=>{raw.slot=10;},raw=>{raw.slot=2**53;},raw=>{raw.slot=0;},raw=>{delete raw.meta.err;},
  raw=>{delete raw.meta;},raw=>{delete raw.meta.fee;},raw=>{delete raw.meta.preBalances;},raw=>{raw.meta.postBalances=[];},
  raw=>{raw.meta.preBalances[0]=-1;},raw=>{raw.meta.postBalances[0]=2**53;}];
 for(const mutate of mutations){
  const f=fixture();f.failSend();await assert.rejects(preparePacketSafeTrade(f.input));
  const original=f.input.connection.getTransaction;f.input.connection.getTransaction=async()=>{const raw=await original();mutate(raw);return raw;};
  await assert.rejects(preparePacketSafeTrade(f.input),/Account setup is uncertain/);assert.equal(f.signed.length,1);assert.equal(f.refreshes,0);
 }
 const missingErrors=fixture();missingErrors.failSend();await assert.rejects(preparePacketSafeTrade(missingErrors.input));
 missingErrors.input.connection.getSignatureStatuses=async()=>({value:[{slot:9,confirmationStatus:'finalized'}]});
 const original=missingErrors.input.connection.getTransaction;missingErrors.input.connection.getTransaction=async()=>{const raw=await original();delete raw.meta.err;return raw;};
 await assert.rejects(preparePacketSafeTrade(missingErrors.input),/Account setup is uncertain/);assert.equal(missingErrors.signed.length,1);
});
test('callback-only recovery is rejected before signing because it cannot reload the original pending setup',async()=>{
 const f=fixture();f.input.setupStorage=null;
 await assert.rejects(preparePacketSafeTrade(f.input),/recovery|journal/i);assert.equal(f.signed.length,0);assert.equal(f.sent.length,0);
 const unreadable=fixture();unreadable.input.setupStorage.getItem=()=>{throw Error('unreadable');};
 await assert.rejects(preparePacketSafeTrade(unreadable.input),/journal is unreadable/);assert.equal(unreadable.signed.length,0);
 const lost=fixture();lost.input.setupStorage.setItem=()=>{};
 await assert.rejects(preparePacketSafeTrade(lost.input),/journal could not be persisted/);assert.equal(lost.sent.length,0);
});
test('unsafe, fractional and nonnumeric wallet balance rejects before signing setup',async()=>{
 for(const amount of [2**53,-1,0.5,NaN,Infinity,'20000000',null]){
  const f=fixture();f.input.connection.getBalance=async()=>amount;
  await assert.rejects(preparePacketSafeTrade(f.input),/balance.*unavailable|balance.*invalid/i);assert.equal(f.signed.length,0);
 }
});
