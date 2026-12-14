import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,TransactionMessage,VersionedTransaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {initializeCommunityMintBudget,enforceCommunityMintBudget,communityMintDebitProof,verifyCommunityMintDebitEvidence,bindCommunityMintMaximum} from '../server/community-mint-budget.mjs';
import {createCommunityPayerReservations,boundedCommunityDebit} from '../server/community-payer-reservations.mjs';
import {DEVNET_GENESIS_HASH} from '../server/automatic-reward-chain.mjs';
import {executeCommunityJournal} from '../server/community-execution-journal.mjs';
const fixture=()=>{
 const authority=String(Keypair.generate().publicKey),mint=String(Keypair.generate().publicKey),programId=String(Keypair.generate().publicKey),approvedHash='a'.repeat(64);
 const state={communityExecutions:{}},store={read:async()=>structuredClone(state),update:async fn=>fn(state)},connection={getGenesisHash:async()=>DEVNET_GENESIS_HASH,getBalanceAndContext:async()=>({context:{slot:1000},value:4000000000})};
 const config={cluster:'devnet',authority,mint,programId,approvedHash,limitLamports:'50000000'};
 const intent={cluster:'devnet',authority,mint,programId,approvedHash,action:String(Keypair.generate().publicKey)};
 return {state,store,connection,config,intent,authority,mint};
};
test('internal initialization is Devnet-only immutable and refuses any existing unsigned or signed financial attempt',async()=>{
 const f=fixture();await initializeCommunityMintBudget({...f,...f.config});await initializeCommunityMintBudget({...f,...f.config});
 await assert.rejects(initializeCommunityMintBudget({...f,...f.config,limitLamports:'49000000'}));
 const wrong=fixture();wrong.connection.getGenesisHash=async()=> 'mainnet';await assert.rejects(initializeCommunityMintBudget({...wrong,...wrong.config}));
 for(const value of [null,false,{}, {signature:'existing',intent:f.intent}]){
  const g=fixture();g.state.communityExecutions[`community:${g.mint}:wallet`]=value;await assert.rejects(initializeCommunityMintBudget({...g,...g.config}));
 }
});
test('all normal worker reservations atomically share the selected-mint50m cap even with ample3SOL reserve',async()=>{
 const f=fixture();await initializeCommunityMintBudget({...f,...f.config});
 for(let n=0;n<2;n++){const row={intent:f.intent};bindCommunityMintMaximum(row,boundedCommunityDebit(5000,9995000,'held'+n));row.signature='unknown'+n;f.state.communityExecutions[`community:${f.mint}:held${n}`]=row;}
 const requests=[];for(let n=0;n<4;n++){
  const key=`community:${f.mint}:recipient${n}`,token='token'+n,intent={...f.intent,action:'recipient'+n},intentHash='hash'+n;
  f.state.communityExecutions[key]={intent,intentHash,token,leaseUntil:10000,status:'preparing'};
  const reservations=createCommunityPayerReservations({...f,key,payer:f.authority,intentHash,token,now:()=>1,reserveLamports:'3000000000',lookupOnly:()=>false});
  requests.push(reservations.reserve({quote:boundedCommunityDebit(5000,9995000,token)}));
 }
 const results=await Promise.allSettled(requests);assert.equal(results.filter(x=>x.status==='fulfilled').length,3);assert.equal(results.filter(x=>x.status==='rejected').length,1);
 assert.equal(Object.values(f.state.communityExecutions).filter(row=>row?.debitReservation).length,3);
});
test('actual finalized native debit reduces a hold while unknown and failed-without-native-proof keep maximum liability',async()=>{
 const f=fixture();await initializeCommunityMintBudget({...f,...f.config});const rows=f.state.communityExecutions;
 const k=`community:${f.mint}:paid`,row=rows[k]={intent:f.intent,status:'finalized'};bindCommunityMintMaximum(row,boundedCommunityDebit(5000,9995000,'held'));row.signature='original';
 assert.throws(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:f.intent,total:45000000n,now:1}));
 row.mintDebitMaximumLamports='1';assert.throws(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:f.intent,total:45000000n,now:1}));row.mintDebitMaximumLamports='10000000';
 row.mintDebitProof={signature:'original',payer:f.authority,finalized:true,slot:1000,payerDebitLamports:'1'};
 assert.throws(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:f.intent,total:49000000n,now:1}),'Normalized spend without raw bound evidence cannot release a maximum');
});
test('owner approval is separate, while malformed cap state and changed program or payer cannot evade the cap',async()=>{
 const f=fixture();await initializeCommunityMintBudget({...f,...f.config});
 assert.doesNotThrow(()=>enforceCommunityMintBudget({state:f.state,key:`community:${f.mint}:approve`,intent:{...f.intent,kind:'snapshot-approval-v1',action:'approve',authority:String(Keypair.generate().publicKey)},total:2000000n,now:1}));
 for(const change of [{authority:String(Keypair.generate().publicKey)},{programId:String(Keypair.generate().publicKey)},{approvedHash:'b'.repeat(64)}])
  assert.throws(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:{...f.intent,...change},total:1n,now:1}));
 f.state.communityExecutions.__mint_budgets_v1=null;assert.throws(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:f.intent,total:1n,now:1}));
});
test('expired original keeps its frozen quote and full wire without permitting another signing attempt',async()=>{
 const f=fixture(),payer=Keypair.generate(),recipient=Keypair.generate().publicKey;f.config.authority=String(payer.publicKey);f.intent.authority=f.config.authority;
 await initializeCommunityMintBudget({...f,...f.config});let valid=true,fee=5000,rent=1000000,blockhash=String(Keypair.generate().publicKey),signs=0;
 Object.assign(f.connection,{getFeeForMessage:async()=>({value:fee}),isBlockhashValid:async()=>({value:valid}),getBlockHeight:async()=>1151,
  getSignatureStatuses:async()=>({value:[null]}),getTransaction:async()=>null,sendRawTransaction:async()=>{throw Error('Unknown outcome');}});
 const args={store:f.store,connection:f.connection,key:`community:${f.mint}:${recipient}`,intent:{...f.intent,action:String(recipient)},
  authority:{publicKey:payer.publicKey,get secretKey(){signs++;return payer.secretKey;}},expiresAt:10000,now:()=>100000,prove:async()=>null,
  prepare:async()=>({transaction:new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:blockhash,
   instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:recipient,lamports:1})]}).compileToV0Message()),lastValidBlockHeight:1000,estimatedRentLamports:String(rent)})};
 let prepares=0,sends=0;const prepare=args.prepare,send=f.connection.sendRawTransaction;args.prepare=async()=>{prepares++;return prepare();};f.connection.sendRawTransaction=async(...input)=>{sends++;return send(...input);};
 await executeCommunityJournal(args);const first=structuredClone(f.state.communityExecutions[args.key]),firstSends=sends;valid=false;
 assert.equal((await executeCommunityJournal(args)).status,'expired-unlanded');const retired=f.state.communityExecutions[args.key].expiredAttempts.at(-1);
 assert.equal(retired.mintDebitMaximumLamports,first.mintDebitMaximumLamports);assert.deepEqual(retired.mintDebitQuote,first.mintDebitQuote);assert.equal(retired.mintDebitMaximumHash,first.mintDebitMaximumHash);
 const terminal=structuredClone(f.state.communityExecutions[args.key]);assert.equal(terminal.retiredOriginal.signature,first.signature);assert.equal(terminal.retiredOriginal.signedTransaction,first.signedTransaction);assert.equal(terminal.retiredOriginal.blockhash,first.blockhash);assert.equal(terminal.retiredOriginal.lastValidBlockHeight,first.lastValidBlockHeight);
 valid=true;fee=10000;rent=1500000;blockhash=String(Keypair.generate().publicKey);
 for(let attempt=0;attempt<2;attempt++)assert.equal((await executeCommunityJournal(args)).status,'expired-unlanded');
 const next=f.state.communityExecutions[args.key];assert.deepEqual(next,terminal);assert.equal(signs,1);assert.equal(prepares,1);assert.equal(sends,firstSends);assert.equal(next.mintDebitMaximumLamports,'1005000');
 assert.throws(()=>bindCommunityMintMaximum(next.retiredOriginal,boundedCommunityDebit(5000,1000000,'replacement')));
});
test('releasing a mint debit maximum requires a crypto-bound finalized receipt with exact native balances',async()=>{
 const run=async mutate=>{
  const f=fixture(),payer=Keypair.generate();f.authority=String(payer.publicKey);f.config.authority=f.authority;f.intent.authority=f.authority;
  await initializeCommunityMintBudget({...f,...f.config});
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:'11111111111111111111111111111111',
   instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:100})]}).compileToV0Message());tx.sign([payer]);
 const signature=bs58.encode(tx.signatures[0]),receipt={slot:1000,transaction:{message:tx.message,signatures:[signature]},
   meta:{err:null,fee:5000,preBalances:[4000000000,0,1],postBalances:[3999994900,100,1]}};
 const status={confirmationStatus:'finalized',slot:1000,err:null},row={intent:f.intent};bindCommunityMintMaximum(row,boundedCommunityDebit(5000,5000,'held'));Object.assign(row,{signature,signedTransaction:Buffer.from(tx.serialize()).toString('base64')});
  f.connection.getTransaction=async()=>receipt;f.connection.getSignatureStatuses=async()=>({value:[status]});
  mutate?.({receipt,status,row});const result=await communityMintDebitProof({...f,row});
  if(result.proof){row.mintDebitProof=result.proof;assert.equal(verifyCommunityMintDebitEvidence(row),5100n);
   const copy=structuredClone(row);copy.mintDebitProof.payerDebitLamports='1';assert.throws(()=>verifyCommunityMintDebitEvidence(copy));
   const maximum=structuredClone(row);maximum.mintDebitMaximumLamports='1';assert.throws(()=>verifyCommunityMintDebitEvidence(maximum));
   f.state.communityExecutions[`community:${f.mint}:paid`]=row;
   assert.doesNotThrow(()=>enforceCommunityMintBudget({state:f.state,key:'next',intent:f.intent,total:49994900n,now:1}));
  }return result;
 };
 assert.equal((await run()).proof.payerDebitLamports,'5100');
 for(const mutate of [f=>{f.receipt.transaction.signatures=['wrong'];},f=>{f.status.slot++;},f=>{delete f.receipt.meta.err;},
  f=>{f.receipt.meta.postBalances[0]=-1;},f=>{f.receipt.meta.preBalances.pop();},f=>{f.receipt.meta.postBalances[0]-=100000;},
  f=>{f.row.signedTransaction=Buffer.alloc(100).toString('base64');},f=>{f.status.err={InstructionError:[0,1]};}])await assert.rejects(run(mutate));
});
