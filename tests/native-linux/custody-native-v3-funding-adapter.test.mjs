import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {custodyV3FundingFixture} from '../helpers/custody-v3-funding-fixture.mjs';
import {prepareCustodyV3FundingRequest,verifyCustodyV3FundingQuote,verifyCustodyV3FundingTerminal} from '../../server/custody-native-v3-funding-adapter.mjs';
import {resolveCustodyNativeContext,decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {prepareCustodyV3FundingIntent,requireCustodyV3FundingTerms} from '../../server/custody-v3-funding-intent.mjs';
import {buildV3PolicyDisbursement} from '../../server/v3-policy-builders.mjs';
import {deriveMintAutomationV3} from '../../mint-automation-v3.js';
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
async function fixture(t,kind){
 const f=await custodyV3FundingFixture(t),context=resolveCustodyNativeContext({store:f.store,generation:f.generation}),authority=Keypair.fromSeed(new Uint8Array(32).fill(12)),prepared=await prepareCustodyV3FundingIntent({...f.options,kind}),d=prepared.descriptor,terms=requireCustodyV3FundingTerms(prepared.intent,{store:f.store,generation:f.generation});
 const built=buildV3PolicyDisbursement({programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,withdrawalId:Buffer.from(d.allocation.withdrawalId,'hex'),category:d.allocation.category,beneficiary:d.allocation.beneficiary,amount:BigInt(d.allocation.amount),holderAmount:BigInt(d.allocation.holderAmount),recipient:d.allocation.recipient,split:terms.split,auto:true});
 const reward=Buffer.alloc(73);disc('RewardVault').copy(reward);authority.publicKey.toBuffer().copy(reward,8);new PublicKey(d.mint).toBuffer().copy(reward,40);reward[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),authority.publicKey.toBuffer(),new PublicKey(d.mint).toBuffer()],new PublicKey(d.programId))[1];
 const automation=deriveMintAutomationV3(d.programId,d.mint),auto=Buffer.alloc(233);Buffer.from('668959b59cb1e7ba','hex').copy(auto);new PublicKey(d.mint).toBuffer().copy(auto,8);new PublicKey(terms.creator).toBuffer().copy(auto,40);built.policy.address.toBuffer().copy(auto,72);authority.publicKey.toBuffer().copy(auto,104);auto[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(d.mint).toBuffer()],new PublicKey(d.programId))[1];
 f.accounts.set(d.authority,{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:10000000000});f.accounts.set(String(built.vault),{owner:SystemProgram.programId,executable:false,data:Buffer.alloc(0),lamports:1000000000});f.accounts.set(d.allocation.recipient,{owner:new PublicKey(d.programId),executable:false,data:reward,lamports:2000000});f.accounts.set(String(automation),{owner:new PublicKey(d.programId),executable:false,data:auto,lamports:2000000});
 f.connection.getAccountInfoAndContext=async(address,options)=>({context:{slot:Math.max(f.clock.slot,options?.minContextSlot||0)},value:f.accounts.get(String(address))||null});
 f.connection.getFeeForMessage=async(_message,options)=>({context:{slot:Math.max(f.clock.slot,options?.minContextSlot||0)},value:5000});f.connection.isBlockhashValid=async(_blockhash,options)=>({context:{slot:Math.max(f.clock.slot,options?.minContextSlot||0)},value:true});f.connection.getBlockHeight=async()=>100;f.connection.getMinimumBalanceForRentExemption=async space=>{assert.equal(space,121);return 1264920;};
 const request=await prepareCustodyV3FundingRequest({store:f.store,generation:f.generation,collectionSignature:f.collected.signature,kind,blockhash:String(authority.publicKey),lastValidBlockHeight:200}),wire=decodeCustodyWire(request.transactionBase64);
 return{...f,context,authority,d,terms,built,request,wire};
}
test('fixed V3 SOL quote charges only actual authority fee and receipt rent and exact native terminal attributes vault principal',async t=>{
 for(const kind of ['community','holder-reward'])await t.test(kind,async t=>{
  const f=await fixture(t,kind),facts=await verifyCustodyV3FundingQuote(f);assert(facts,'Exact fixed V3 quote required');assert.equal(facts.quote.maximumAuthorityDebitLamports,'1269920');assert.equal(facts.quote.maximumWalletDebitLamports,'0');assert.equal(facts.quote.authorityRentLamports,'1264920');assert.equal(facts.quote.rentItems[0].space,121);
  const prior=Transaction.from(Buffer.from(f.request.transactionBase64,'base64'));prior.recentBlockhash=String(Keypair.fromSeed(new Uint8Array(32).fill(99)).publicKey);prior.sign(f.authority);const bucket=kind==='community'?'v3CommunityFunding':'v3HolderRewardFunding';
  await f.store.update(state=>{state[bucket]||={};state[bucket][f.collected.signature]={status:'verification-pending',mint:f.d.mint,collectionSignature:f.collected.signature,signature:bs58.encode(prior.signature),signedTransaction:prior.serialize().toString('base64'),blockhash:prior.recentBlockhash,lastValidBlockHeight:200,amount:f.d.allocation.amount,recipient:f.d.allocation.recipient};});
  assert.equal(await verifyCustodyV3FundingQuote(f),null,'A complete prior original cannot authorize a different fresh message.');await f.store.update(state=>{delete state[bucket][f.collected.signature];});
  const changed={...f.request,transactionBase64:f.request.transactionBase64,intentHash:'f'.repeat(64)};assert.equal(await verifyCustodyV3FundingQuote({...f,request:changed}),null);
  const tx=Transaction.from(Buffer.from(f.request.transactionBase64,'base64'));tx.sign(f.authority);const original={transactionBase64:tx.serialize().toString('base64'),signature:bs58.encode(tx.signature)},message=tx.compileMessage(),names=message.accountKeys.map(String),pre=names.map(name=>f.accounts.get(name)?.lamports||0),post=[...pre],fee=5000,rent=1264920;
  const deltas=new Map([[f.d.authority,-fee-rent],[String(f.built.vault),-Number(f.d.allocation.amount)],[f.d.allocation.recipient,Number(f.d.allocation.amount)],[String(f.built.withdrawal),rent]]);names.forEach((name,n)=>{post[n]+=deltas.get(name)||0;});
  const native={slot:f.clock.slot+10,blockTime:1800000000,transaction:{message,signatures:[original.signature]},meta:{err:null,fee,preBalances:pre,postBalances:post,loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}};f.transactions.set(original.signature,native);f.clock.slot=native.slot+100;
  for(const[name]of deltas){const account=f.accounts.get(name);if(account)f.accounts.set(name,{...account,lamports:post[names.indexOf(name)]});}
  const receipt=Buffer.alloc(121);disc('MintWithdrawalV3').copy(receipt);Buffer.from(f.d.allocation.withdrawalId,'hex').copy(receipt,8);new PublicKey(f.d.mint).toBuffer().copy(receipt,40);receipt[72]=f.d.allocation.category;new PublicKey(f.d.allocation.recipient).toBuffer().copy(receipt,73);receipt.writeBigUInt64LE(BigInt(f.d.allocation.amount),105);receipt.writeBigInt64LE(1800000000n,113);f.accounts.set(String(f.built.withdrawal),{owner:new PublicKey(f.d.programId),executable:false,data:receipt,lamports:rent});
  const policy=f.accounts.get(String(f.built.policy.address)),data=Buffer.from(policy.data);data.writeBigUInt64LE(BigInt(f.d.allocation.amount),192+f.d.allocation.category*8);if(kind==='holder-reward')data.writeBigUInt64LE(BigInt(f.d.allocation.amount),341+8);f.accounts.set(String(f.built.policy.address),{...policy,data});
  const descriptor={request:f.request,quote:{nativeSource:facts.source,quote:facts.quote},original};const proof=await verifyCustodyV3FundingTerminal({context:f.context,descriptor});assert(proof,'Exact fixed V3 terminal required');assert.equal(proof.actualAuthorityDebitLamports,'1269920');assert.equal(proof.nativeEvidence.allocation.allocation.amount,f.d.allocation.amount);
  const receiptAccount=f.accounts.get(String(f.built.withdrawal));f.accounts.set(String(f.built.withdrawal),{...receiptAccount,lamports:rent+123});assert.deepEqual((await verifyCustodyV3FundingTerminal({context:f.context,descriptor})).nativeEvidence,proof.nativeEvidence,'Later receipt donations do not alter original cost evidence.');f.accounts.set(String(f.built.withdrawal),receiptAccount);
  native.meta.postBalances[0]--;assert.equal(await verifyCustodyV3FundingTerminal({context:f.context,descriptor}),null);native.meta.postBalances[0]++;
  native.meta.fee++;assert.equal(await verifyCustodyV3FundingTerminal({context:f.context,descriptor}),null);native.meta.fee--;
  const wrong=Buffer.from(receipt);wrong[73]^=1;f.accounts.set(String(f.built.withdrawal),{owner:new PublicKey(f.d.programId),executable:false,data:wrong,lamports:rent});assert.equal(await verifyCustodyV3FundingTerminal({context:f.context,descriptor}),null);
 });
});
test('V3 funding retains legacy prepared terminal expired batch and concurrent allocation ownership without fresh facts',async t=>{
 for(const kind of ['community','holder-reward'])await t.test(kind,async t=>{
  const f=await fixture(t,kind),bucket=kind==='community'?'v3CommunityFunding':'v3HolderRewardFunding',source=f.collected.signature;
  for(const status of ['prepared','verification-pending','finalized','failed','expired-unlanded']){
   await f.store.update(state=>{state[bucket]||={};state[bucket][source]={status,mint:f.d.mint,collectionSignature:source,signingStarted:true};});assert.equal(await verifyCustodyV3FundingQuote(f),null,status);await f.store.update(state=>{delete state[bucket][source];});
  }
  for(const[id,row]of [[source+':residual:prior',{status:'prepared'}],['batch-original',{status:'verification-pending',batch:{sources:[{source,amount:f.d.allocation.amount}]}}]]){
   await f.store.update(state=>{state[bucket][id]=row;});assert.equal(await verifyCustodyV3FundingQuote(f),null,'Related residual and batch membership cannot start a new allocation.');await f.store.update(state=>{delete state[bucket][id];});
  }
  const fee=f.connection.getFeeForMessage;f.connection.getFeeForMessage=async(...args)=>{const value=await fee(...args);await f.store.update(state=>{state[bucket][source]={status:'prepared'};});return value;};assert.equal(await verifyCustodyV3FundingQuote(f),null,'A concurrent legacy insertion after the fee quote must refuse.');f.connection.getFeeForMessage=fee;await f.store.update(state=>{delete state[bucket][source];});
  const read=f.connection.getTransaction;let collections=0;f.connection.getTransaction=async(signature,...args)=>{const value=await read(signature,...args);if(signature===source&&++collections===2)await f.store.update(state=>{state[bucket][source]={status:'verification-pending',signingStarted:true};});return value;};assert.equal(await verifyCustodyV3FundingQuote(f),null,'An insertion during the second native preparation must refuse.');assert.equal(collections,2);
 });
});
