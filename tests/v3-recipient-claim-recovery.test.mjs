import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey,Keypair} from '@solana/web3.js';
import {createV3RewardFundingRoutes} from '../server/routes/v3-reward-funding.mjs';
import {ensureJournaledClaimAutomation} from '../server/v3-claim-automation.mjs';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';
import {recoverRecipientV3Claim} from '../server/v3-recipient-claim-recovery.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
function fixture({status='finalized',wrongWallet=false,slow=false,proof=true,creatorClaim=false,fresh=false,submissionError=false,setup=false,signerStalled=false,tiny=false}={}) {
 const wallet=Keypair.generate(),mint=key(1),programId=key(2),recipient=wallet.publicKey.toBase58(),creator=key(4),source='2'.repeat(88),signature='3'.repeat(88);
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:creator,pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:key(5)},feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0}}}};
 const settlementProof={mint,programId,claimId:'a'.repeat(64),signature:source,expectedLamports:'1000',categoryLamports:['800','80','30','20','10','30','30']};
 if(tiny){settlementProof.expectedLamports='10';settlementProof.categoryLamports=['8','0','0','0','1','0','1'];}
 const plan=v3AllocationPlan({launch,settlement:{...settlementProof,collectionSignature:source,settlementSignature:source}});
 const row={status,signature,collectionSignature:source,mint,programId,category:4,level:3,recipient,amount:'10',cluster:'devnet',balanceDeltaVerified:status==='finalized',blockhash:key(6),receiptAddress:key(7)};
 if(creatorClaim){launch.creatorWallet=recipient;row.category=0;row.amount='800';delete row.level;}
 if(tiny)row.amount='1';
 const state={launches:{[mint]:launch},collections:{[source]:{mint,signature:source,cluster:'devnet',scope:'per-mint-v3',status:'collected',onchainVerified:true,attribution:'mint-verified',programId,claimId:'a'.repeat(64),router:key(8)}},v3Settlements:{[source]:{mint,cluster:'devnet',status:'finalized',collectionSignature:source,settlementSignature:source,allocationPlan:plan,referralUpline:[key(9),key(10),recipient]}},v3ReferralPayouts:{[`${source}:3`]:row}};
 if(creatorClaim){state.v3CreatorWalletPayout={[source]:row};delete state.v3ReferralPayouts;}
 if(fresh)delete state[creatorClaim?'v3CreatorWalletPayout':'v3ReferralPayouts'][creatorClaim?source:`${source}:3`];
 const localAuthority=Keypair.generate();let finishSign;const authority=signerStalled?{publicKey:localAuthority.publicKey,remoteSign:()=>new Promise(resolve=>{finishSign=resolve;})}:localAuthority;
 let setupInput,automationAccount=null,automationSends=0;
 let response,reads=0,sends=0;
 const route=createV3RewardFundingRoutes({body:async req=>req.body||{},store:{read:async()=>state,update:async fn=>fn(state)},solanaCluster:'devnet',solanaRpcUrl:'http://unused.invalid',v3AuthorityKeypair:()=>authority,originAllowed:()=>true,referralSession:async()=>({wallet:wrongWallet?key(11):recipient,expiresAt:Date.now()+60000}),env:{FUNDED_V3_OPERATIONS_RECIPIENT:key(12),FUNDED_V3_REFERRAL_PAYOUT_ENABLED:'true',FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},initializeClaimAutomation:setup?args=>{setupInput=args.input;return ensureJournaledClaimAutomation(args);}:async()=>({ready:true}),ensureAutomation:async()=>true,loadSettlement:async()=>settlementProof,connectionFactory:()=>({getAccountInfo:async()=>automationAccount,getBalance:async()=>1000000,getMinimumBalanceForRentExemption:async()=>900000,getLatestBlockhash:async()=>({blockhash:key(6),lastValidBlockHeight:100}),isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>50,getTransaction:()=>{reads++;return slow?new Promise(()=>{}):Promise.resolve(null);}}),verifyReadiness:async()=>{if(!fresh)throw Error('Replay must not rerun unrelated readiness');return{ready:true,configuredRouter:key(8),protectedPolicy:true};},rewardChainFactory:()=>({readiness:async()=>({constrainedPayouts:true})}),loadFunding:async args=>{await args.connection.getTransaction();return proof?{...row,status:undefined,balanceDeltaVerified:true}:null;},submitTransaction:async({transaction})=>{if(transaction.instructions[0].data.subarray(0,8).toString('hex')==='eb5ffb58dc9a8635'){automationSends++;const data=Buffer.alloc(233);Buffer.from('668959b59cb1e7ba','hex').copy(data);[setupInput.mint,setupInput.creator,setupInput.policy,...setupInput.recipients].forEach((k,i)=>new PublicKey(k).toBuffer().copy(data,8+32*i));const[,bump]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(setupInput.mint).toBuffer()],new PublicKey(setupInput.programId));data[232]=bump;automationAccount={owner:new PublicKey(setupInput.programId),data};return bs58.encode(transaction.signature);}sends++;if(!fresh)throw Error('Unexpected broadcast');row.signature=bs58.encode(transaction.signature);if(submissionError)throw Error('Ambiguous send timeout');return row.signature;},retryState:async()=>({retry:false,reason:'Prior payment is on chain'}),proofTimeoutMs:1000,claimProofTimeoutMs:slow?40:1000,claimSignTimeoutMs:signerStalled?40:1000,respond:(_res,status,data)=>{response={status,data};}});
 const run=async body=>{await route({method:'POST',body},{},new URL(`http://unused.invalid/api/tokens/${mint}/v3-${creatorClaim?'creator-wallet-payout':'referral-payout'}/${source}${creatorClaim?'':'/3'}`));return {response,reads,sends,automationSends};};
 // A fresh claim first answers with the transaction the claiming wallet signs and pays for.
 const claim=async()=>{
  const prepared=await run();
  assert.equal(prepared.response.status,202);assert.equal(prepared.response.data.status,'awaiting-wallet-signature');assert.equal(prepared.sends,0);
  const transaction=Transaction.from(Buffer.from(prepared.response.data.transaction,'base64'));
  assert.equal(transaction.feePayer.toBase58(),recipient);
  transaction.partialSign(wallet);
  return run({walletSignedTransaction:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')});
 };
 return {state,row,wallet,finishSign:()=>finishSign?.(new Uint8Array(64)),run,claim};
}
test('paid claim replay verifies only its own exact funding proof and returns the same signature',async()=>{
 const f=fixture();const {response,sends}=await f.run();assert.equal(response.status,200);assert.equal(response.data.signature,f.row.signature);assert.equal(response.data.amount,'10');assert.equal(sends,0);
});

test('repeated collection replay preserves the combined withdrawal identity and total',async()=>{
 const source='2'.repeat(88),signature='3'.repeat(88),mint=key(1),programId=key(2),recipient=key(3);
 const batch={withdrawalId:'a'.repeat(64),totalAmount:'20',sources:[{source,amount:'10'},{source:'4'.repeat(88),amount:'10'}]};
 const row={status:'finalized',cluster:'devnet',signature,mint,programId,collectionSignature:source,category:0,recipient,amount:'10',batch};
 const settled={status:'finalized',settlementSignature:source,allocationPlan:{creatorDirected:{walletLamports:'10'}}};
 const launch={creatorWallet:recipient,pumpFeeRoute:{initialAuthority:key(5)}};
 const state={launches:{[mint]:launch},v3Settlements:{[source]:settled},v3CreatorWalletPayout:{[source]:row}},reads=[];
 const args={recipientClaim:true,kind:'creator-wallet',claimSession:{wallet:recipient},settled,collectionSignature:source,state,
  store:{update:async change=>change(state)},ledger:'v3CreatorWalletPayout',solanaCluster:'devnet',mint,programId,launch,
  authority:{publicKey:new PublicKey(key(6))},claimRead:read=>read({connection:{}}),retryState:()=>assert.fail('A paid claim cannot request another send'),
  loadFunding:async input=>{reads.push({withdrawalId:input.withdrawalId.toString('hex'),amount:String(input.amount)});
   return input.withdrawalId.toString('hex')===batch.withdrawalId&&input.amount===20n
    ?{cluster:'devnet',signature,mint,programId,category:0,recipient,amount:'20',balanceDeltaVerified:true}:null;}};
 for(let i=0;i<2;i++){
  const result=await recoverRecipientV3Claim(args);assert.equal(result.status,200);assert.equal(result.data.signature,signature);
  assert.deepEqual(state.v3CreatorWalletPayout[source].batch,batch);assert.equal(result.data.batchTotalAmount,'20');
 }
 assert.deepEqual(reads,[{withdrawalId:batch.withdrawalId,amount:'20'},{withdrawalId:batch.withdrawalId,amount:'20'}]);
 args.state=structuredClone(state);
 args.store.update=async change=>{state.v3CreatorWalletPayout[source].batch={...batch,withdrawalId:'b'.repeat(64)};return change(state);};
 const conflict=await recoverRecipientV3Claim(args);assert.equal(conflict.status,409);
 assert.equal(state.v3CreatorWalletPayout[source].batch.withdrawalId,'b'.repeat(64),'A changed batch cannot be overwritten by an earlier proof.');
});
test('wrong referral wallet is rejected before RPC even when RPC is stalled',async()=>{
 const {response,reads,sends}=await fixture({wrongWallet:true,slow:true}).run();assert.equal(response.status,403);assert.equal(reads,0);assert.equal(sends,0);
});
test('stalled signed claim recovery returns pending same signature without sending again',async()=>{
 const f=fixture({status:'verification-pending',slow:true});const {response,sends}=await f.run();assert.equal(response.status,202);assert.equal(response.data.status,'verification-pending');assert.equal(response.data.signature,f.row.signature);assert.equal(response.data.balanceDeltaVerified,undefined);assert.equal(sends,0);assert.equal(f.state.v3ReferralPayouts[`${f.row.collectionSignature}:3`].status,'verification-pending');
});
test('signed claim with exact finalized proof is recovered without broadcast',async()=>{
 const f=fixture({status:'verification-pending'});const {response,sends}=await f.run();assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.equal(response.data.balanceDeltaVerified,true);assert.equal(sends,0);
});
test('ambiguous on-chain payment without exact proof stays pending instead of resending',async()=>{
 const f=fixture({status:'verification-pending',proof:false});const {response,sends}=await f.run();assert.equal(response.status,202);assert.equal(response.data.signature,f.row.signature);assert.equal(sends,0);
});
import {Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {submitCreatorSettlement} from '../server/creator-settlement-transaction.mjs';
function signedTransaction(){const authority=Keypair.generate();const transaction=new Transaction({feePayer:authority.publicKey,recentBlockhash:key(12)}).add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:new PublicKey(key(13)),lamports:1}));transaction.partialSign(authority);return{authority,transaction};}
test('journaled claim submission returns its exact signature without polling finality',async()=>{
 const {authority,transaction}=signedTransaction();let polls=0;
 const signature=await submitCreatorSettlement({authority,transaction,waitForFinalization:false,timeoutMs:20,connection:{isBlockhashValid:async()=>({value:true}),sendRawTransaction:async()=>bs58.encode(transaction.signature),getSignatureStatuses:async()=>{polls++;throw Error('No finality polling on claim request');}}});
 assert.equal(signature,bs58.encode(transaction.signature));assert.equal(polls,0);
});
test('slow broadcast reports a pending journal and never resends',async()=>{
 const {authority,transaction}=signedTransaction();let sends=0;
 await assert.rejects(submitCreatorSettlement({authority,transaction,waitForFinalization:false,timeoutMs:20,connection:{isBlockhashValid:async()=>({value:true}),sendRawTransaction:()=>{sends++;return new Promise(()=>{});}}}),error=>error.code==='V3_CLAIM_PENDING');
 assert.equal(sends,1);
});
test('expired request cannot broadcast after a late blockhash validation',async()=>{
 const {authority,transaction}=signedTransaction();let sends=0,finish;
 await assert.rejects(submitCreatorSettlement({authority,transaction,waitForFinalization:false,timeoutMs:20,connection:{isBlockhashValid:()=>new Promise(resolve=>{finish=resolve;}),sendRawTransaction:async()=>{sends++;return bs58.encode(transaction.signature);}}}),error=>error.code==='V3_CLAIM_PENDING');
 finish({value:true});await new Promise(resolve=>setTimeout(resolve,5));assert.equal(sends,0);
});
test('creator finalized replay recovers the same exact signature',async()=>{const f=fixture({creatorClaim:true});const {response,sends}=await f.run();assert.equal(response.status,200);assert.equal(response.data.amount,'800');assert.equal(response.data.signature,f.row.signature);assert.equal(sends,0);});
test('fresh claim with ambiguous send returns its durable pending signature and replay never sends again',async()=>{
 const f=fixture({fresh:true,status:'verification-pending',submissionError:true});const first=await f.claim();assert.equal(first.response.status,202);assert.equal(first.sends,1);assert.ok(first.response.data.signature);assert.equal(first.response.data.balanceDeltaVerified,undefined);
 const saved=f.state.v3ReferralPayouts[`${f.row.collectionSignature}:3`];assert.equal(saved.signature,first.response.data.signature);assert.ok(saved.signedTransaction);
 const replay=await f.run();assert.equal(replay.response.data.signature,saved.signature);assert.equal(replay.sends,1);
});
import {ensureMintAutomationV3} from '../server/mint-automation-v3.mjs';
test('read-only claim automation verification cannot initialize or sign a missing account',async()=>{
 let signs=0,sends=0;
 await assert.rejects(ensureMintAutomationV3({initialize:false,connection:{getAccountInfo:async()=>null,sendRawTransaction:async()=>{sends++;}},authority:{publicKey:new PublicKey(key(5)),remoteSign:async()=>{signs++;}},programId:key(2),mint:key(1),creator:key(4),policy:new PublicKey(key(8)),recipients:[key(3),key(9),key(10),key(11)]}),/must be initialized/);
 assert.equal(signs,0);assert.equal(sends,0);
});
test('a saved claim conflicting with its frozen exact amount is rejected before RPC',async()=>{
 const f=fixture();f.row.amount='11';const {response,reads,sends}=await f.run();assert.equal(response.status,409);assert.equal(reads,0);assert.equal(sends,0);
});
test('tiny manual referral claim progresses with automatic funding off and missing automation',async()=>{const f=fixture({fresh:true,setup:true,tiny:true,status:'verification-pending'});const {response,sends,automationSends}=await f.claim();assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.equal(response.data.amount,'1');assert.equal(automationSends,1);assert.equal(sends,1);assert.equal(f.state.v3MintAutomationInitializations[f.row.mint].status,'account-ready');});
test('stalled payout signing returns within budget and late signature cannot journal or send',async()=>{const f=fixture({fresh:true,signerStalled:true,status:'verification-pending'});const{response,sends}=await f.claim();assert.equal(response.status,503);assert.equal(sends,0);assert.equal(f.state.v3ReferralPayouts[`${f.row.collectionSignature}:3`],undefined);f.finishSign();await new Promise(setImmediate);assert.equal(f.state.v3ReferralPayouts[`${f.row.collectionSignature}:3`],undefined);assert.equal((await Promise.resolve(sends)),0);});
