import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction,VersionedTransaction,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {bitmapPayoutFixture} from './readiness/reward-bitmap-fixture.mjs';
import {createPayoutFixture} from './readiness/reward-payout-fixture-core.mjs';
import {devnetPayoutContext} from './readiness/devnet-payout-context.mjs';
import {readRewardExpiryContext} from '../server/reward-expiry-context.mjs';
import {bitmapCanonicalRows} from '../server/reward-bitmap-attempt.mjs';
import {rewardBatchTransaction} from '../server/reward-batch.mjs';
import {quotePairedClaimCosts,verifyPairedClaimNativeCosts} from '../server/paired-claim-costs.mjs';
import {buildPairedClaimTransaction} from '../server/paired-claim-intent.mjs';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {verifyCustodyRewardQuote,verifyCustodyRewardTerminal,deriveCustodyRewardIntent,buildCustodyRewardTransaction} from '../server/custody-native-reward-adapter.mjs';
import {rewardDiscriminator} from '../server/reward-rent.mjs';
import {buildRewardManifest} from '../reward-merkle.js';
const blockhash=String(Keypair.fromSeed(new Uint8Array(32).fill(91)).publicKey);
function fixture(){
 const f=bitmapPayoutFixture(),input={cluster:'devnet',programId:String(f.program),programDataSha256:f.release.programDataSha256,mint:String(f.mint),blockhash,lastValidBlockHeight:2000,plan:f.plan,leaves:f.plan.manifest.leaves,computeUnits:10000};
 f.connection.isBlockhashValid=async()=>({context:{slot:f.slot},value:true});f.connection.getBlockHeight=async()=>1000;
 const request={version:1,generationId:'offline-custody',generationIdentityDigest:'a'.repeat(64),genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',authority:String(f.operator),family:'reward',sources:[{kind:'protected-v3-launch',mint:String(f.mint),sourceHash:'b'.repeat(64)}],receivingWallets:input.leaves.map(l=>l.recipient),adapter:{kind:'reward-bitmap-payout-v1',input}};
 Object.assign(request,deriveCustodyRewardIntent({request}));
 const before={vault:String(f.vault),reserve:String(f.reserve),originalAuthority:String(f.original),tokenProgram:null};
 const transaction=rewardBatchTransaction(bitmapCanonicalRows({...input,currentAuthority:f.operator,before}),f.operator,blockhash,input.computeUnits);
 const wire=()=>{const raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),v=VersionedTransaction.deserialize(raw);return{transaction:v,message:Buffer.from(v.message.serialize()),raw,requiredSigners:[String(f.operator)],signatures:[]};};
 request.transactionBase64=wire().raw.toString('base64');return{f,input,request,transaction,wire,context:{connection:f.connection,generation:null}};
}
test('fixed reward bitmap quote derives its immutable cycle identity and exact single fee before any signer',async()=>{
 const x=fixture(),facts=await verifyCustodyRewardQuote({...x,wire:x.wire()});assert.equal(facts.family,'reward');assert.equal(facts.quote.networkFeeLamports,'5000');assert.equal(facts.quote.maximumAuthorityDebitLamports,'5000');assert.equal(facts.quote.maximumWalletDebitLamports,'0');assert.deepEqual(facts.resolvedAccountKeys,x.transaction.compileMessage().accountKeys.map(String));assert.equal(x.f.sends+x.f.signingCalls,0);
});
test('reward quote rejects changed message payer source recipient immutable root and stale lifetime',async()=>{
 for(const mutate of [x=>x.transaction.add(SystemProgram.transfer({fromPubkey:x.f.operator,toPubkey:x.f.recipient,lamports:1})),x=>x.request.sources[0].mint=String(x.f.operator),x=>x.request.receivingWallets.reverse(),x=>x.input.plan.manifest.root='f'.repeat(64),x=>x.f.connection.isBlockhashValid=async()=>({context:{slot:x.f.slot},value:false})]){
  const x=fixture();mutate(x);if(x.transaction.instructions.length>3)x.request.transactionBase64=x.wire().raw.toString('base64');await assert.rejects(verifyCustodyRewardQuote({...x,wire:x.wire()}));assert.equal(x.f.sends+x.f.signingCalls,0);
 }
});
test('fixed setup builders reject arbitrary transfers and distinguish source mint from funded asset',async()=>{
 const x=fixture(),input={cluster:x.input.cluster,programId:x.input.programId,programDataSha256:x.input.programDataSha256,mint:x.input.mint,blockhash,lastValidBlockHeight:2000};
 const tx=buildCustodyRewardTransaction({kind:'reward-vault-v1',input,authority:x.request.authority});assert.equal(tx.instructions.length,1);assert.equal(String(tx.instructions[0].keys[1].pubkey),input.mint);assert.equal(tx.compileMessage().header.numRequiredSignatures,1);
 assert.throws(()=>buildCustodyRewardTransaction({kind:'caller-callback',input,authority:x.request.authority}));
});
function setupFixture(phase,{token2022=false}={}){
 const x=fixture(),{f,request}=x,input={cluster:x.input.cluster,programId:x.input.programId,programDataSha256:x.input.programDataSha256,mint:x.input.mint,blockhash,lastValidBlockHeight:2000},authority=String(f.operator);
 const [vault,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),f.operator.toBuffer(),f.mint.toBuffer()],f.program),vaultBytes=Buffer.alloc(73);rewardDiscriminator('account','RewardVault').copy(vaultBytes);f.operator.toBuffer().copy(vaultBytes,8);f.mint.toBuffer().copy(vaultBytes,40);vaultBytes[72]=bump;
 if(phase!=='vault')f.rows.set(String(vault),{owner:f.program,executable:false,data:vaultBytes,lamports:5000});
 if(phase==='reserve')input.asset='SOL';
 if(phase==='cycle'){
  const reserve=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),vault.toBuffer(),SystemProgram.programId.toBuffer()],f.program),bytes=Buffer.alloc(81);rewardDiscriminator('account','RewardReserve').copy(bytes);vault.toBuffer().copy(bytes,8);SystemProgram.programId.toBuffer().copy(bytes,40);bytes[80]=reserve[1];f.rows.set(String(reserve[0]),{owner:f.program,executable:false,data:bytes,lamports:1000});
  input.plan=structuredClone(f.plan);input.plan.status='prepared';input.plan.cycle=String(PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),vault.toBuffer(),Buffer.from(input.plan.manifest.cycleId,'hex')],f.program)[0]);input.bitmap=true;
 }
 let before={};if(phase.startsWith('funding'))input.amount='100';
 if(phase==='funding-token'){
  const token=token2022?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID,mint=Keypair.fromSeed(new Uint8Array(32).fill(92)).publicKey,mintData=Buffer.alloc(82);mintData[44]=6;mintData[45]=1;
  input.asset=String(mint);input.decimals=6;f.rows.set(String(mint),{owner:token,executable:false,data:mintData,lamports:1000});
  const source=getAssociatedTokenAddressSync(mint,f.operator,false,token),bytes=Buffer.alloc(165);mint.toBuffer().copy(bytes);f.operator.toBuffer().copy(bytes,32);bytes.writeBigUInt64LE(1000n,64);bytes[108]=1;f.rows.set(String(source),{owner:token,executable:false,data:bytes,lamports:1000});before={tokenProgram:String(token)};
 }
 request.adapter={kind:`reward-${phase}-v1`,input};request.receivingWallets=[];Object.assign(request,deriveCustodyRewardIntent({request}));
 const transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority,before}),raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),wire={transaction:VersionedTransaction.deserialize(raw),message:transaction.serializeMessage(),raw,requiredSigners:[authority],signatures:[]};request.transactionBase64=raw.toString('base64');return{...x,input,transaction,wire};
}
test('fixed vault reserve cycle and authority funding quotes use native fee rent and principal without a wallet debit',async()=>{
 for(const phase of ['vault','reserve','cycle','funding-sol','funding-token'])for(const token2022 of phase==='funding-token'?[false,true]:[false]){
  const x=setupFixture(phase,{token2022}),facts=await verifyCustodyRewardQuote(x);assert.equal(facts.phase,phase);assert.equal(facts.quote.maximumWalletDebitLamports,'0');assert.equal(facts.quote.maximumAuthorityDebitLamports,phase==='funding-sol'?'5100':'6000');assert.equal(facts.quote.nativeTransfers?.[0]?.lamports,phase==='funding-sol'?'100':undefined);assert.equal(x.f.sends+x.f.signingCalls,0);
 }
});
test('native token funding quote rejects a foreign frozen or underfunded authority source account before reservation',async()=>{
 for(const change of [a=>a.owner=SystemProgram.programId,a=>a.data[108]=2,a=>a.data.writeBigUInt64LE(99n,64),a=>a.data.fill(0,0,32)]){
  const x=setupFixture('funding-token'),token=x.transaction.instructions[1].keys[0].pubkey;change(x.f.rows.get(String(token)));await assert.rejects(verifyCustodyRewardQuote(x));
 }
});
test('new cycle identity cannot be relabeled with a caller cycle address network or asset',async()=>{
 for(const change of [x=>x.input.plan.cycle=String(x.f.operator),x=>x.input.plan.genesisHash='foreign-genesis',x=>x.input.plan.asset=String(x.f.operator)]){
  const x=setupFixture('cycle');change(x);await assert.rejects(async()=>{Object.assign(x.request,deriveCustodyRewardIntent({request:x.request}));await verifyCustodyRewardQuote(x);});
 }
});
async function setupTerminalFixture(phase){
 const x=setupFixture(phase),facts=await verifyCustodyRewardQuote(x),{f,input,request,transaction}=x;transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const raw=transaction.serialize(),{default:bs58}=await import('bs58'),signature=bs58.encode(transaction.signature),message=transaction.compileMessage(),names=message.accountKeys.map(String),pre=names.map(a=>f.rows.get(a)?.lamports??f.balances.get(a)??0),post=[...pre];post[0]-=Number(facts.quote.networkFeeLamports);
 const vault=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),f.operator.toBuffer(),f.mint.toBuffer()],f.program),reserve=input.plan?PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),vault[0].toBuffer(),SystemProgram.programId.toBuffer()],f.program):null;
 for(const r of facts.quote.rentItems){post[names.indexOf(r.address)]+=Number(r.lamports);post[0]-=Number(r.lamports);let data=Buffer.alloc(r.space),owner=f.program;
  if(r.kind==='vault'){rewardDiscriminator('account','RewardVault').copy(data);f.operator.toBuffer().copy(data,8);f.mint.toBuffer().copy(data,40);data[72]=vault[1];}
  if(r.kind==='reserve'){const a=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),vault[0].toBuffer(),SystemProgram.programId.toBuffer()],f.program);rewardDiscriminator('account','RewardReserve').copy(data);vault[0].toBuffer().copy(data,8);SystemProgram.programId.toBuffer().copy(data,40);data[80]=a[1];}
  if(r.kind==='cycle'){const p=input.plan;rewardDiscriminator('account','RewardBitmapCycle').copy(data);vault[0].toBuffer().copy(data,8);Buffer.from(p.manifest.cycleId,'hex').copy(data,40);Buffer.from(p.manifest.root,'hex').copy(data,72);SystemProgram.programId.toBuffer().copy(data,104);data.writeBigUInt64LE(BigInt(p.manifest.totalAmount),136);data.writeBigInt64LE(BigInt(p.cutoffAt),152);data.writeBigInt64LE(BigInt(p.payoutAt),160);data.writeUInt32LE(p.manifest.leaves.length,168);data[172]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),vault[0].toBuffer(),Buffer.from(p.manifest.cycleId,'hex')],f.program)[1];data[173]=1;data.writeUInt32LE(Math.ceil(p.manifest.leaves.length/8),174);f.rows.get(String(reserve[0])).data.writeBigUInt64LE(BigInt(p.manifest.totalAmount),72);}
  if(r.kind==='vault-ata'){owner=TOKEN_PROGRAM_ID;new PublicKey(input.asset).toBuffer().copy(data);vault[0].toBuffer().copy(data,32);data[108]=1;}
  f.rows.set(r.address,{owner,executable:false,data,lamports:Number(r.lamports)});
 }
 for(const transfer of facts.quote.nativeTransfers||[]){post[names.indexOf(transfer.source)]-=Number(transfer.lamports);post[names.indexOf(transfer.destination)]+=Number(transfer.lamports);}
 let preTokenBalances=[],postTokenBalances=[];if(phase==='funding-token'){
  const source=transaction.instructions[1].keys[0].pubkey,dest=transaction.instructions[1].keys[2].pubkey,balance=(a,owner,amount)=>({accountIndex:names.indexOf(String(a)),mint:input.asset,owner:String(owner),programId:String(TOKEN_PROGRAM_ID),uiTokenAmount:{amount:String(amount),decimals:input.decimals}});
  preTokenBalances=[balance(source,f.operator,1000)];postTokenBalances=[balance(source,f.operator,900),balance(dest,vault[0],100)];f.rows.get(String(source)).data.writeBigUInt64LE(900n,64);f.rows.get(String(dest)).data.writeBigUInt64LE(100n,64);
 }
 const native={slot:f.slot,blockTime:200010,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post,preTokenBalances,postTokenBalances}};f.connection.getTransaction=async()=>native;f.connection.getSignatureStatuses=async()=>({context:{slot:f.slot},value:[{slot:f.slot,err:null,confirmationStatus:'finalized'}]});
 const descriptor={request:structuredClone(request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:raw.toString('base64'),signature},messageHash:createHash('sha256').update(transaction.serializeMessage()).digest('hex')};return{...x,facts,native,descriptor};
}
test('fixed setup cycle and funding terminal proofs require the original native account token and fee transitions',async()=>{
 for(const phase of ['vault','reserve','cycle','funding-sol','funding-token']){
  const x=await setupTerminalFixture(phase);assert.equal((await verifyCustodyRewardTerminal({context:x.context,descriptor:x.descriptor}))?.outcome,'succeeded',phase);
  x.native.meta.postBalances[0]--;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor:x.descriptor}),null,phase);
 }
});
function receiptFixture(options={}){
 const f=createPayoutFixture(devnetPayoutContext(),options),input={cluster:'devnet',programId:String(f.program),programDataSha256:f.release.programDataSha256,mint:String(f.mint),blockhash,lastValidBlockHeight:2000,plan:f.plan,leaf:f.leaf};
 f.connection.isBlockhashValid=async()=>({context:{slot:f.slot},value:true});f.connection.getBlockHeight=async()=>1000;
 const request={version:1,generationId:'offline-custody',generationIdentityDigest:'a'.repeat(64),genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',authority:String(f.operator),family:'reward',sources:[{kind:'protected-v3-launch',mint:String(f.mint),sourceHash:'b'.repeat(64)}],receivingWallets:[f.leaf.recipient],adapter:{kind:'reward-payout-v1',input}};Object.assign(request,deriveCustodyRewardIntent({request}));
 const before={vault:String(f.vault),reserve:String(f.reserve),payment:String(f.payment(f.leaf)),originalAuthority:String(f.original),tokenProgram:options.asset?String(f.tokenProgram):null},transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority:request.authority,before}),raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),wire={transaction:VersionedTransaction.deserialize(raw),message:transaction.serializeMessage(),raw,requiredSigners:[request.authority],signatures:[]};request.transactionBase64=raw.toString('base64');return{f,input,request,transaction,wire,context:{connection:f.connection,generation:null}};
}
test('token receipt quotes require the actual canonical funded source ATA on SPL and extension-free Token2022',async()=>{
 for(const tokenProgram of [TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID]){
  const asset=String(Keypair.fromSeed(new Uint8Array(32).fill(93)).publicKey),x=receiptFixture({asset,tokenProgram});await assert.rejects(verifyCustodyRewardQuote(x),'A missing native source cannot authorize token payout expense.');
  const data=Buffer.alloc(165);new PublicKey(asset).toBuffer().copy(data);x.f.vault.toBuffer().copy(data,32);data.writeBigUInt64LE(1000n,64);data[108]=1;x.f.rows.set(String(x.f.vaultToken),{owner:tokenProgram,executable:false,data,lamports:1000});
  const facts=await verifyCustodyRewardQuote(x);assert.equal(facts.quote.maximumAuthorityDebitLamports,'7000');assert.equal(facts.quote.rentItems.find(r=>r.kind==='destination-ata').space,tokenProgram===TOKEN_PROGRAM_ID?165:170);
  data[108]=2;await assert.rejects(verifyCustodyRewardQuote(x));
 }
});
test('receipt payout quote shares the maintained canonicalizer and exact receipt terminal proof',async()=>{
 const x=receiptFixture(),facts=await verifyCustodyRewardQuote(x);assert.equal(facts.quote.maximumAuthorityDebitLamports,'6000');x.transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const raw=x.transaction.serialize(),signature=await x.f.connection.sendRawTransaction(raw),descriptor={request:structuredClone(x.request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:raw.toString('base64'),signature},messageHash:createHash('sha256').update(x.transaction.serializeMessage()).digest('hex')};
 assert.equal((await verifyCustodyRewardTerminal({context:x.context,descriptor}))?.outcome,'succeeded');
 x.f.payoutTransaction.meta.postBalances[0]--;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor}),null);
});
test('expiry quote and terminal bind the original cycle exact native fee and unpaid liability release',async()=>{
 const x=fixture(),{f,request}=x;f.connection.getBlockTime=async()=>200700;
 delete x.input.leaves;delete x.input.computeUnits;request.adapter.kind='reward-expiry-v1';request.receivingWallets=[];Object.assign(request,deriveCustodyRewardIntent({request}));
 const c=await readRewardExpiryContext({connection:f.connection,programId:f.program,currentAuthority:f.operator,plan:f.plan,cluster:'devnet'}),transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input:x.input,authority:request.authority,before:c}),raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),wire={transaction:VersionedTransaction.deserialize(raw),message:transaction.serializeMessage(),raw,requiredSigners:[request.authority],signatures:[]};request.transactionBase64=raw.toString('base64');
 const facts=await verifyCustodyRewardQuote({...x,wire});assert.equal(facts.quote.maximumAuthorityDebitLamports,'5000');transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const signed=transaction.serialize();
 const {default:bs58}=await import('bs58'),signature=bs58.encode(transaction.signature),message=transaction.compileMessage(),pre=message.accountKeys.map(a=>f.rows.get(String(a))?.lamports??f.balances.get(String(a))??0),post=[...pre];post[0]-=5000;
 f.rows.get(String(f.cycle)).data[173]=0;const reserve=f.rows.get(String(f.reserve)).data;reserve.writeBigUInt64LE(reserve.readBigUInt64LE(72)-300n,72);
 const native={slot:f.slot,blockTime:200700,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post}};f.connection.getTransaction=async()=>native;f.connection.getSignatureStatuses=async()=>({context:{slot:f.slot},value:[{slot:f.slot,err:null,confirmationStatus:'finalized'}]});
 const descriptor={request:structuredClone(request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:signed.toString('base64'),signature},messageHash:createHash('sha256').update(transaction.serializeMessage()).digest('hex')};assert.equal((await verifyCustodyRewardTerminal({context:x.context,descriptor}))?.outcome,'succeeded');
 native.meta.fee++;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor}),null);
});
test('exact bitmap original terminal reuses the maintained native verifier and rejects fee message and bank mutations',async()=>{
 const x=fixture(),facts=await verifyCustodyRewardQuote({...x,wire:x.wire()});x.transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const raw=x.transaction.serialize(),signature=await x.f.connection.sendRawTransaction(raw);
 const descriptor={request:structuredClone(x.request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:raw.toString('base64'),signature},messageHash:createHash('sha256').update(x.transaction.serializeMessage()).digest('hex')};
 const proof=await verifyCustodyRewardTerminal({context:x.context,descriptor});assert.equal(proof?.outcome,'succeeded');assert.equal(proof.actualAuthorityDebitLamports,'5000');
 x.f.payoutTransaction.meta.fee++;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor}),null);x.f.payoutTransaction.meta.fee--;
 const changed=structuredClone(descriptor);changed.request.adapter.input.leaves[0].amount='201';assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor:changed}),null);
 x.f.proofAvailable=false;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor}),null);
});
test('terminal cost facts cannot be substituted by a second inconsistent RPC metadata payload for the same original',async()=>{
 const x=fixture(),facts=await verifyCustodyRewardQuote({...x,wire:x.wire()});x.transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const raw=x.transaction.serialize(),signature=await x.f.connection.sendRawTransaction(raw),descriptor={request:structuredClone(x.request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:raw.toString('base64'),signature},messageHash:createHash('sha256').update(x.transaction.serializeMessage()).digest('hex')};
 let calls=0;const native=x.f.payoutTransaction;x.f.connection.getTransaction=async()=>{calls++;if(calls===1)return native;const changed={...native,meta:structuredClone(native.meta)};changed.meta.postBalances[0]+=5000;return changed;};
 const proof=await verifyCustodyRewardTerminal({context:x.context,descriptor});assert(proof===null||proof.actualAuthorityDebitLamports==='5000','An inconsistent second native payload changed the attributed authority expense.');
});
test('cleanup native facts require every retained paid original alias and exact receipt rent refund',async()=>{
 const x=receiptFixture(),{f,request}=x,manifest=buildRewardManifest({cycleId:f.plan.manifest.cycleId,asset:'SOL',allocations:[{recipient:String(f.recipient),amount:'200'}]});f.plan.manifest=manifest;f.plan.payments={};f.plan.status='paid';f.leaf=manifest.leaves[0];
 const cycle=f.rows.get(String(f.cycle)).data;Buffer.from(manifest.root,'hex').copy(cycle,72);cycle.writeBigUInt64LE(200n,136);cycle.writeBigUInt64LE(200n,144);cycle.writeUInt32LE(1,168);f.rows.set(String(f.payment(f.leaf)),f.receipt(f.leaf));
 const paidBefore={vault:String(f.vault),reserve:String(f.reserve),payment:String(f.payment(f.leaf)),originalAuthority:String(f.original),tokenProgram:null},paidInput={...x.input,plan:f.plan,leaf:f.leaf},paidTx=buildCustodyRewardTransaction({kind:'reward-payout-v1',input:paidInput,authority:request.authority,before:paidBefore});paidTx.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));
 const {default:bs58}=await import('bs58'),paidSignature=bs58.encode(paidTx.signature),paidMessage=paidTx.compileMessage(),paidNames=paidMessage.accountKeys.map(String),paidPre=paidNames.map(a=>f.rows.get(a)?.lamports??f.balances.get(a)??0),paidPost=[...paidPre];paidPre[paidNames.indexOf(String(f.payment(f.leaf)))]=0;paidPost[0]-=6000;paidPost[paidNames.indexOf(String(f.vault))]-=200;paidPost[paidNames.indexOf(String(f.recipient))]+=200;
 const paidNative={slot:f.slot,blockTime:200010,transaction:{message:paidMessage,signatures:[paidSignature]},meta:{err:null,fee:5000,preBalances:paidPre,postBalances:paidPost}};f.plan.payments[f.leaf.recipient]={signature:paidSignature};f.connection.getTransaction=async signature=>signature===paidSignature?paidNative:null;
 delete x.input.leaf;x.input.leaves=[f.leaf];request.adapter.kind='reward-cleanup-v1';request.receivingWallets=[];Object.assign(request,deriveCustodyRewardIntent({request}));
 const before={record:{reserved:true},vault:String(f.vault),cycle:String(f.cycle),receipts:[{address:String(f.payment(f.leaf))}]},transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input:x.input,authority:request.authority,before}),raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),wire={transaction:VersionedTransaction.deserialize(raw),message:transaction.serializeMessage(),raw,requiredSigners:[request.authority],signatures:[]};request.transactionBase64=raw.toString('base64');
 const facts=await verifyCustodyRewardQuote({...x,wire});assert.equal(facts.requiredArchiveAliases.length,1);assert.equal(facts.policy.resourceMode,'exclusive');assert.equal(facts.quote.maximumAuthorityDebitLamports,'5000');assert.equal(facts.quote.authorityRentLamports,'0');
 transaction.sign(Keypair.fromSeed(new Uint8Array(32).fill(33)));const signed=transaction.serialize(),signature=bs58.encode(transaction.signature),message=transaction.compileMessage(),names=message.accountKeys.map(String),pre=names.map(a=>f.rows.get(a)?.lamports??f.balances.get(a)??0),post=[...pre];post[0]+=1000-5000;post[names.indexOf(String(f.payment(f.leaf)))]=0;
 const native={slot:f.slot,blockTime:200010,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post}};f.connection.getTransaction=async s=>s===signature?native:s===paidSignature?paidNative:null;f.connection.getSignatureStatuses=async()=>({context:{slot:f.slot},value:[{slot:f.slot,err:null,confirmationStatus:'finalized'}]});cycle[173]=0;f.rows.delete(String(f.payment(f.leaf)));
 const descriptor={request:structuredClone(request),quote:{nativeSource:facts.source,quote:facts.quote},original:{transactionBase64:signed.toString('base64'),signature},messageHash:createHash('sha256').update(transaction.serializeMessage()).digest('hex')};assert.equal((await verifyCustodyRewardTerminal({context:x.context,descriptor}))?.actualAuthorityDebitLamports,'4000');
 native.meta.postBalances[0]++;assert.equal(await verifyCustodyRewardTerminal({context:x.context,descriptor}),null);
});
test('paired nonzero priority remains a diagnostic part of total native fee and is never added twice',async()=>{
 const f=await pairedClaimFixture(),before=structuredClone(f.before);before.priority={units:100000,microLamports:'10000'};before.networkFeeLamports='11000';
 const quote=quotePairedClaimCosts({intent:f.intent,phase:f.phase,before});assert.equal(quote.priorityFeeLamports,'1000');assert.equal(quote.maximumWalletDebitLamports,String(BigInt(quote.walletRentLamports)+11000n));assert.equal(quote.maximumAuthorityDebitLamports,quote.authorityRentLamports);
 const transaction=buildPairedClaimTransaction({intent:f.intent,phase:f.phase,before}),keys=transaction.compileMessage().accountKeys.map(String),preBalances=keys.map(a=>Number(before.accounts[a]?.lamports||0)),postBalances=[...preBalances];
 for(const item of quote.rentItems){const n=keys.indexOf(item.address);postBalances[n]=Number(item.lamports);postBalances[keys.indexOf(item.payer)]-=Number(item.lamports);}
 postBalances[keys.indexOf(quote.feePayer)]-=11000;
 const meta={fee:11000,preBalances,postBalances};assert.equal(verifyPairedClaimNativeCosts({intent:f.intent,phase:f.phase,before,transaction,meta}).networkFeeLamports,'11000');assert.throws(()=>verifyPairedClaimNativeCosts({intent:f.intent,phase:f.phase,before,transaction,meta:{...meta,fee:12000}}));
});
