import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {readFile} from 'node:fs/promises';
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';import {getFeeRecipient,getBuybackFeeRecipient} from '@pump-fun/pump-swap-sdk';
import {productionCandidate,waitForProductionApproval,requireProductionSpec,awaitDurableBuybackAck} from '../scripts/devnet-e2e/buyback-production-review.mjs';
import {buybackHash,messageTemplateHash} from '../scripts/devnet-e2e/buyback-worker-acceptance.mjs';import {PROGRAM_ID,PROGRAM_DATA_SHA256} from '../scripts/devnet-e2e/config.mjs';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
function fixture(){const source='3cmdgKnkNTXaA8AuLD7SsqzBSF2mrRCZdnKziYw1YLu2UbeJPoj6fHgbKjCFfW9p5RerswSczJmRae8rXYLmu2nu',mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';
 const transaction=fee=>new VersionedTransaction(new TransactionMessage({payerKey:key(1),recentBlockhash:String(key(4)),instructions:[new TransactionInstruction({programId:new PublicKey(PROGRAM_ID),keys:[{pubkey:key(2),isSigner:true,isWritable:false},{pubkey:fee,isSigner:false,isWritable:true}],data:Buffer.from('same bounded source quote')})]}).compileToV0Message());
 const first=transaction(key(3)),initial={version:1,cluster:'devnet',programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,mint,source,settlementSignature:source,authority:String(key(1)),priceSigner:String(key(2)),
  orderKey:source,round:1,buybackId:'',venue:'amm',messageTemplateHash:messageTemplateHash(first.message),qaProvenance:{mint,accepted:true,artifactSha256:'a'.repeat(64)},maximumAuthorityDebitLamports:'5000000',maximumVaultDebitLamports:'100000',minimumAuthorityLamports:'3000000000',
  quote:{maxTotalDebit:'14815',minBaseAmountOut:'549'},unsignedTransactionBase64:Buffer.from(first.serialize()).toString('base64'),preparedAt:new Date().toISOString(),deadlineAt:new Date(Date.now()+240000).toISOString(),receiptAddress:String(key(5)),vault:String(key(6)),fundedMint:String(key(7)),pool:String(key(8))};
 return{initial,transaction,built:{receipt:key(5),vault:key(6),boughtMint:key(7),pool:key(8)}};
}
const {v3BuybackId}=await import('../server/v3-buyback-instruction.mjs');
function candidateFixture(){const f=fixture();f.initial.buybackId=v3BuybackId([f.initial.source],1).toString('hex');const candidate=productionCandidate({initial:f.initial,initialPlanDigest:'a'.repeat(64),transaction:f.transaction(key(9)),quoted:f.initial.quote,built:f.built,
 source:f.initial.source,mint:f.initial.mint,orderKey:f.initial.orderKey,round:1,buybackId:f.initial.buybackId});return{...f,candidate};}
test('actual production route stops unsigned review before independent price or authority signing',async()=>{
 const text=(await readFile(new URL('../server/routes/v3-buyback.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n'),start=text.indexOf('    if(!reserveCheck.ready)'),end=text.indexOf('\n    const signature=',start);
 const execute=new Function('reserveCheck','json','res','reviewUnsigned','connection','signed','programId','priceService','requestPriceSignature','authority','cosignBuyback','signTransaction','quoted','built','mint','collectionSignature','next','id','latest','return(async()=>{'+text.slice(start,end)+'})();');
 let price=0,authority=0,review=0;
 await assert.rejects(execute({ready:true},()=>{}, {},async()=>{review++;throw Error('Exact actual-production root approval absent.');},{},{},PROGRAM_ID,{},()=>{},{},async()=>{price++;},async()=>{authority++;},{},{},'mint','source',{key:'source',round:1},Buffer.alloc(32),{}),/approval absent/);
 assert.deepEqual({price,authority,review},{price:0,authority:0,review:1});
});
test('AMM SDK independently selects protocol and buyback fee recipients so unchanged budgets need actual-message review',()=>{
 const config={protocolFeeRecipients:[key(3),key(9)],buybackFeeRecipients:[key(10),key(11)]},random=Math.random;let first,second;
 try{Math.random=()=>0;first=[getFeeRecipient(config,false),getBuybackFeeRecipient(config)];Math.random=()=>0.99;second=[getFeeRecipient(config,false),getBuybackFeeRecipient(config)];}finally{Math.random=random;}
 assert.deepEqual(first.map(String),[String(key(3)),String(key(10))]);assert.deepEqual(second.map(String),[String(key(9)),String(key(11))]);
 const f=fixture();assert.notEqual(messageTemplateHash(f.transaction(first[0]).message),messageTemplateHash(f.transaction(second[0]).message));
});
test('changed production candidate preserves custody, original source caps and deadline until exact IPC hash approval',async()=>{
 const {initial,candidate}=candidateFixture();assert.notEqual(candidate.messageTemplateHash,initial.messageTemplateHash);assert.equal(candidate.spec.deadlineAt,initial.deadlineAt);
 for(const change of [s=>s.source='wrong',s=>s.maximumAuthorityDebitLamports='5000001',s=>s.quote.maxTotalDebit='14816',s=>s.deadlineAt=new Date(Date.parse(initial.deadlineAt)+1000).toISOString()]){const bad=structuredClone(candidate.spec);change(bad);assert.throws(()=>requireProductionSpec(initial,bad));}
 for(const invalid of [false,true]){const ipc=new EventEmitter();let request;ipc.send=row=>{request=row;};let authorized=false;
  const pending=waitForProductionApproval(ipc,candidate,{deadlineAt:initial.deadlineAt}).then(spec=>{authorized=true;return spec;});await Promise.resolve();assert.equal(authorized,false);assert.equal(request.type,'production-unsigned-candidate');
  ipc.emit('message',{type:'approve-production-candidate',candidateDigest:invalid?'b'.repeat(64):request.candidateDigest,messageHash:candidate.messageHash});
  if(invalid)await assert.rejects(pending,/approval hash/);else assert.equal((await pending).messageTemplateHash,candidate.messageTemplateHash);
 }
});
test('expired original watchdog refuses approved production hash without signing or extending its lifetime',async()=>{
 const {initial,candidate}=candidateFixture(),ipc=new EventEmitter();let request,now=Date.now();ipc.send=row=>{request=row;};
 const pending=waitForProductionApproval(ipc,candidate,{deadlineAt:initial.deadlineAt,now:()=>now});now=Date.parse(initial.deadlineAt)-29000;
 ipc.emit('message',{type:'approve-production-candidate',candidateDigest:request.candidateDigest,messageHash:candidate.messageHash});await assert.rejects(pending,/deadline expired/);
});
test('fresh signing lifetime flag requires an explicit matching root approval instead of silently replacing the message',async()=>{
 const {candidate}=candidateFixture();candidate.spec.lifetimePolicy='one-confirmed-after-template-review';const ipc=new EventEmitter();let request;ipc.send=row=>{request=row;};
 const pending=waitForProductionApproval(ipc,candidate,{deadlineAt:candidate.spec.deadlineAt});ipc.emit('message',{type:'approve-production-candidate',candidateDigest:request.candidateDigest,messageHash:candidate.messageHash});
 await assert.rejects(pending,/Explicit one-fresh-lifetime/);
});
test('durable lifetime and signed-original acknowledgements cannot be replaced by an unmatched hash',async()=>{
 for(const [type,ackType]of [['signing-lifetime-sealed','ack-signing-lifetime-seal'],['signed-original-before-transport','ack-signed-original']]){
  const ipc=new EventEmitter();let request;ipc.send=row=>{request=row;};let permitted=false;
  const pending=awaitDurableBuybackAck(ipc,{wire:'exact-original'},{type,ackType,deadlineAt:new Date(Date.now()+120000).toISOString()}).then(()=>{permitted=true;});
  assert.equal(permitted,false);assert.equal(request.type,type);ipc.emit('message',{type:ackType,digest:'wrong-original'});await assert.rejects(pending);assert.equal(permitted,false);
 }
});
