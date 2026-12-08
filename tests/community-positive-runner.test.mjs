import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID,TOKEN_PROGRAM_ID,AccountLayout,MintLayout,createAssociatedTokenAccountIdempotentInstruction,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {createCommunityBuySigner,releaseReconciledRunnerLock,recoverCommunityStageCompletions} from '../scripts/devnet-e2e/community-live-journal.mjs';
import {preparePacketSafeTrade,tradePacketBytes} from '../trade-account-setup.js';
import bs58 from 'bs58';
const fixture=()=>{
 const wallet=Keypair.generate(),mint=Keypair.generate().publicKey,state={wires:{}},disk={};let signs=0,saves=0;
 const setup=()=>new Transaction({feePayer:wallet.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey,getAssociatedTokenAddressSync(mint,wallet.publicKey),wallet.publicKey,mint));
 const trade=()=>new Transaction({feePayer:wallet.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(new TransactionInstruction({programId:Keypair.generate().publicKey,keys:[],data:Buffer.alloc(0)}));
 const options={state,wallet:wallet.publicKey,save:async()=>{saves++;Object.assign(disk,structuredClone(state));},simulate:async tx=>tx.instructions.every(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID))?1000000:370000000,
  sign:async tx=>{signs++;tx.partialSign(wallet);return tx;},finalizeOriginal:async signature=>{const row=state.wires[signature];assert(row.attempted);row.finalizedSlot=9;row.payerDebitLamports=row.maximumDebitLamports;}};
 return {wallet,state,disk,options,setup,trade,get signs(){return signs;},get saves(){return saves;}};
};
test('one actual setup plus one main trade persist distinct originals; restart never signs a second main trade',async()=>{
 const f=fixture(),provider=createCommunityBuySigner(f.options);const setup=await provider.signTransaction(f.setup());
 const first=Object.values(f.state.wires)[0];assert.match(first.label,/^buy:setup:/);assert.equal(f.disk.wires[first.signature].transactionBase64,setup.serialize().toString('base64'));first.attempted=true;
 await provider.signTransaction(f.trade());const rows=Object.values(f.state.wires);assert.equal(rows.length,2);assert.equal(rows[1].label,'buy:trade');assert.equal(f.signs,2);
 const restarted=createCommunityBuySigner({...f.options,state:structuredClone(f.state)});await assert.rejects(restarted.signTransaction(f.trade()),/original|main/i);assert.equal(f.signs,2);
});
test('uncertain setup blocks new wallet signatures; failed durable save prevents broadcast-ready result',async()=>{
 const f=fixture(),provider=createCommunityBuySigner(f.options);await provider.signTransaction(f.setup());
 await assert.rejects(provider.signTransaction(f.trade()));assert.equal(f.signs,1);
 const g=fixture();g.options.save=async()=>{throw Error('disk full');};await assert.rejects(createCommunityBuySigner(g.options).signTransaction(g.trade()),/disk full/);
 assert.equal(Object.values(g.disk).length,0);
});
test('separate setup and main debit estimates share the original funded buy cap',async()=>{
 const f=fixture(),provider=createCommunityBuySigner(f.options);await provider.signTransaction(f.setup());Object.values(f.state.wires)[0].attempted=true;
 f.options.simulate=async()=>375000000;const updated=createCommunityBuySigner(f.options);await assert.rejects(updated.signTransaction(f.trade()),/cap|bound/i);assert.equal(f.signs,1);
});
test('reconcile releases runner lock only after proof for every attempted original; uncertainty retains it',async()=>{
 let removed=0;const state={wires:{one:{signature:'one',attempted:true},two:{signature:'two',attempted:true}}};
 await assert.rejects(releaseReconciledRunnerLock({state,prove:async signature=>{if(signature==='two')throw Error('uncertain');},remove:async()=>{removed++;}}));assert.equal(removed,0);
 await releaseReconciledRunnerLock({state,prove:async()=>{},remove:async()=>{removed++;}});assert.equal(removed,1);
});
test('restart after finalized main trade retries its original public receipt and completes without another signing step',async()=>{
 const state={wires:{buy:{label:'buy:trade',signature:'original',quoteId:'frozen-quote',attempted:true,finalizedSlot:9}},completed:{}};let records=0,saved=0;
 await assert.rejects(recoverCommunityStageCompletions({state,recordBuy:async()=>{throw Error('lost API acknowledgement');},save:async()=>{saved++;}}));assert.equal(state.completed.buy,undefined);
 await recoverCommunityStageCompletions({state,recordBuy:async row=>{records++;assert.equal(row.signature,'original');return {signature:'original',finalized:true};},save:async()=>{saved++;}});
 assert.equal(state.completed.buy,'original');assert.equal(records,1);assert.equal(saved,1);
});
function sdkFixture(){
 const f=fixture(),mint=Keypair.generate().publicKey,other=Keypair.generate().publicKey,owners=[f.wallet.publicKey,other],atas=owners.map(owner=>getAssociatedTokenAddressSync(mint,owner));
 const creates=owners.map((owner,i)=>createAssociatedTokenAccountIdempotentInstruction(f.wallet.publicKey,atas[i],owner,mint));
 const swap=new TransactionInstruction({programId:Keypair.generate().publicKey,keys:Array.from({length:23},()=>({pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:true})),data:Buffer.alloc(130)});
 const accounts=new Map(),setupRows=new Map(),blockhash=String(Keypair.generate().publicKey);let sent,uncertain=false;
 const mintData=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mintData);accounts.set(String(mint),{owner:TOKEN_PROGRAM_ID,data:mintData});
 const trade={user:f.wallet.publicKey,mint:Keypair.generate().publicKey,side:'buy',inputAmount:0.2,slippagePercent:1,quoteMint:String(mint),quoteDecimals:6,instructions:[...creates,swap],feePolicy:{tradeReferralQuote:{id:'old',expiresAt:new Date(Date.now()+120000).toISOString()}}};
 const connection={getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:100}),getMultipleAccountsInfo:async keys=>keys.map(k=>accounts.get(String(k))||null),getMinimumBalanceForRentExemption:async()=>1000000,getBalance:async()=>20000000,getFeeForMessage:async()=>({value:5000}),
  sendRawTransaction:async wire=>{sent=Transaction.from(wire);const signature=bs58.encode(sent.signature),row=f.state.wires[signature];assert.equal(f.disk.wires[signature].transactionBase64,Buffer.from(wire).toString('base64'));row.attempted=true;
   if(uncertain)throw Error('Lost acknowledgement');owners.forEach((owner,i)=>{const data=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint,owner,amount:0n,delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);accounts.set(String(atas[i]),{owner:TOKEN_PROGRAM_ID,data});});return signature;},
  getSignatureStatuses:async()=>({value:[uncertain?null:{confirmationStatus:'finalized',err:null,slot:9}]}),getTransaction:async()=>{const message=sent.compileMessage(),pre=message.accountKeys.map(()=>20000000);return {slot:9,meta:{err:null,fee:5000,preBalances:pre,postBalances:[...pre]},transaction:{message,signatures:[bs58.encode(sent.signature)]}};}};
 const input={connection,provider:createCommunityBuySigner(f.options),trade,refreshTrade:async()=>({...trade,instructions:[...creates,swap],feePolicy:{tradeReferralQuote:{id:'fresh',expiresAt:new Date(Date.now()+120000).toISOString()}}}),
  setupStorage:{getItem:key=>setupRows.get(key)||null,setItem:(key,value)=>setupRows.set(key,value)},assertWalletCurrent:()=>{},onStatus:()=>{}};
 return {...f,input,get signs(){return f.signs;},uncertain:()=>{uncertain=true;}};
}
test('actual oversized SDK preparation signs canonical setup then refreshed main with different durable action identities',async()=>{
 const f=sdkFixture();assert(tradePacketBytes(f.input.trade.instructions,f.wallet.publicKey)>1232);await preparePacketSafeTrade(f.input);
 const main=new Transaction({feePayer:f.wallet.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(...f.input.trade.instructions);
 await f.input.provider.signTransaction(main);const rows=Object.values(f.state.wires);assert.equal(rows.length,2);assert(rows[0].label.startsWith('buy:setup:'));assert.equal(rows[1].label,'buy:trade');assert.equal(f.signs,2);
});
test('SDK lost-ack setup restart uses original journal and cannot reach a new wallet approval',async()=>{
 const f=sdkFixture();f.uncertain();await assert.rejects(preparePacketSafeTrade(f.input),/uncertain|signature/i);assert.equal(f.signs,1);
 f.input.provider=createCommunityBuySigner(f.options);await assert.rejects(preparePacketSafeTrade(f.input),/uncertain|signature/i);assert.equal(f.signs,1);assert.equal(Object.values(f.state.wires).length,1);
});
