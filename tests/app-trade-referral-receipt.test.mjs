import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyAppTradeReferralReceipt} from '../server/app-trade-referral-receipt.mjs';
import BN from 'bn.js';
import {Keypair,PublicKey,SystemProgram} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync,MintLayout} from '@solana/spl-token';
import {getPumpAmmProgram,PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda,poolPda} from '@pump-fun/pump-swap-sdk';
import {walletTradeRows,readWalletTradeHistory} from '../server/wallet-trades.mjs';
import deletedMints from '../config/deleted-devnet-mints.json' with {type:'json'};
import {SOLANA_GENESIS} from '../solana-network.js';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../distribution-policy.js';
import {createTradeReferralPolicy,allocateTradeReferralFee} from '../app-trade-referrals.js';
import {createAppTradeReferralService} from '../server/app-trade-referral-service.mjs';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
function fixture(paired=false,assets={}){
 const trader=key(1),treasury=key(3),referralVault=key(4),mint=assets.mint||key(8),quoteMint=paired?(assets.quoteMint||key(9)):String(NATIVE_MINT);
 const policy=createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT),upline=[key(2)],signature='1'.repeat(88),program=getPumpAmmProgram({});
 const quote={id:'fixture-quote',cluster:'devnet',trader,treasury,referralVault,mint,side:'buy',quoteMint,quoteDecimals:paired?6:9,
  quoteAmountRaw:'1000000000',tradeBps:100,policy,upline,...allocateTradeReferralFee({feeRaw:'10000000',trader,upline,policy}),
  createdAt:new Date(100000).toISOString(),expiresAt:new Date(400000).toISOString()};
 const type=program.idl.types.find(row=>row.name==='buyEvent'),event={};
 for(const field of type.type.fields)event[field.name]=field.type==='pubkey'?new PublicKey(key(10)):field.type==='bool'?false:field.type==='string'?'buy':new BN(0);
 Object.assign(event,{user:new PublicKey(trader),pool:canonicalPumpPoolPda(new PublicKey(mint),new PublicKey(quoteMint)),
  baseAmountOut:new BN(1000),userQuoteAmountIn:new BN(1000000000),poolBaseTokenReserves:new BN(1000000),poolQuoteTokenReserves:new BN(1000000000)});
 const layout=program.coder.events.layouts.get('buyEvent'),buffer=Buffer.alloc(4096),size=layout.layout.encode(event,buffer);
 const encoded=Buffer.concat([Buffer.from(layout.discriminator),buffer.subarray(0,size)]).toString('base64');
 const atas=[trader,treasury,referralVault].map(owner=>String(getAssociatedTokenAddressSync(new PublicKey(quoteMint),new PublicKey(owner),true,TOKEN_PROGRAM_ID)));
 const accounts=[trader,treasury,referralVault,mint,...(paired?atas:[key(5),key(6),key(7)])];
 const balance=(accountIndex,owner,asset,amount,decimals)=>({accountIndex,owner,mint:asset,uiTokenAmount:{amount,decimals},programId:String(TOKEN_PROGRAM_ID)});
 const memo={programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),parsed:'app-trade-referrals:fixture-quote'};
 const transfers=paired?[{programId:TOKEN_PROGRAM_ID,parsed:{type:'transferChecked',info:{source:atas[0],destination:atas[1],authority:trader,mint:quoteMint,tokenAmount:{amount:'9940000',decimals:6}}}},
  {programId:TOKEN_PROGRAM_ID,parsed:{type:'transferChecked',info:{source:atas[0],destination:atas[2],authority:trader,mint:quoteMint,tokenAmount:{amount:'60000',decimals:6}}}}]
  :[treasury,referralVault].map((destination,index)=>({programId:SystemProgram.programId,parsed:{type:'transfer',info:{source:trader,destination,lamports:index?60000:9940000}}}));
 const transaction={slot:50,blockTime:200,transaction:{signatures:[signature],message:{accountKeys:accounts.map((pubkey,index)=>({pubkey:new PublicKey(pubkey),signer:index===0})),instructions:[memo,...transfers]}},
  meta:{err:null,fee:5000,preBalances:accounts.map(()=>100000000),postBalances:[89995000,109940000,100060000,100000000,100000000,100000000,100000000],
   preTokenBalances:[balance(3,trader,mint,'0',6)],postTokenBalances:[balance(3,trader,mint,'1000',6)],
   logMessages:[`Program ${PUMP_AMM_PROGRAM_ID} invoke [1]`,`Program data: ${encoded}`,`Program ${PUMP_AMM_PROGRAM_ID} success`]}};
 if(paired)for(const [field,amounts] of [['preTokenBalances',['5000000000','0','0']],['postTokenBalances',['3990000000','9940000','60000']]])
  transaction.meta[field].push(...[trader,treasury,referralVault].map((owner,index)=>balance(index+4,owner,quoteMint,amounts[index],6)));
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null,slot:50}]}),getParsedTransaction:async()=>transaction};
 if(paired){const data=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000n,decimals:6,isInitialized:true,
  freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);connection.getAccountInfo=async()=>({data,owner:TOKEN_PROGRAM_ID});}
 return {connection,quote,signature,transaction};
}
test('wallet history excludes deleted Devnet trades before its bounded display limit',async()=>{
 const retired=fixture(false,{mint:deletedMints[0]}),paired=fixture(true,{quoteMint:deletedMints[0]}),current=fixture();
 const transactions=Array.from({length:35},(_,index)=>{
  const transaction=structuredClone((index===34?current:index<17?retired:paired).transaction);
  transaction.transaction.message.accountKeys=(index===34?current:index<17?retired:paired).transaction.transaction.message.accountKeys;
  transaction.transaction.signatures=['1'.repeat(64-index)+'2'.repeat(index)];
  transaction.slot=50+index;transaction.blockTime=index===34?200:300+index;
  if(index<34){
   const logs=transaction.meta.logMessages;
   transaction.meta.logMessages=[logs[0],logs[1],logs[1],logs[1],logs[2]];
   transaction.meta.postTokenBalances[0].uiTokenAmount.amount='3000';
  }
  return transaction;
 });
 const originals=structuredClone(transactions),references=transactions.map(transaction=>({signature:transaction.transaction.signatures[0],slot:transaction.slot,blockTime:transaction.blockTime,confirmationStatus:'finalized',err:null}));
 const decoder=getPumpAmmProgram({}).coder.events;
 assert.equal(transactions.flatMap((transaction,index)=>walletTradeRows({transaction,reference:references[index],wallet:current.quote.trader,decodePoolEvent:decoder.decode.bind(decoder),anyQuote:true})).length,103);
 for(const cluster of ['devnet','mainnet-beta']){
  let receiptReads=0;
  const result=await readWalletTradeHistory({wallet:current.quote.trader,cluster,nowSeconds:400,connection:{
   getGenesisHash:async()=>SOLANA_GENESIS[cluster],
   getSignaturesForAddress:async(_wallet,options,commitment)=>{assert.deepEqual(options,{limit:50});assert.equal(commitment,'finalized');return references;},
   getTransaction:async(signature,options)=>{receiptReads++;assert.deepEqual(options,{commitment:'finalized',maxSupportedTransactionVersion:1});return transactions.find(row=>row.transaction.signatures[0]===signature);},
  }});
  assert.equal(receiptReads,35);assert.equal(result.scannedSignatures,35);assert.equal(result.signatureLimit,50);assert.equal(result.rowLimit,100);
  assert.equal(result.trades.length,cluster==='devnet'?1:100);
  assert.equal(result.coverage,cluster==='devnet'?'complete':'partial');
  if(cluster==='devnet'){
   assert.equal(result.trades[0].signature,references[34].signature);assert.equal(result.trades[0].mint,current.quote.mint);
   assert.ok(!result.adjustedMints.includes(deletedMints[0]));
  }else assert.ok(result.trades.some(row=>row.mint===deletedMints[0])&&result.trades.some(row=>row.quoteMint===deletedMints[0]));
  assert.deepEqual(structuredClone(transactions),originals);
 }
});
test('receipt rejects Mainnet before querying transaction',async()=>{
 await assert.rejects(verifyAppTradeReferralReceipt({connection:{},quote:{cluster:'mainnet-beta'},signature:'1'.repeat(88)}),/Devnet/);
});
test('PostgreSQL jsonb field ordering preserves valid allocations and still rejects changed level amounts',async()=>{
 const context=fixture();
 context.quote.levels=context.quote.levels.map(({level,recipient,amountRaw})=>({amountRaw,recipient,level}));
 assert.equal((await verifyAppTradeReferralReceipt(context)).finalized,true);
 context.quote.levels[0].amountRaw='60001';
 await assert.rejects(verifyAppTradeReferralReceipt(context),/allocation changed/);
});
test('receipt rejects failed finalized transaction and missing actual trade',async()=>{
 const context=fixture();context.transaction.meta.err={InstructionError:[0,'failed']};
 await assert.rejects(verifyAppTradeReferralReceipt(context),/receipt|transaction|failed/i);
});
for(const paired of [false,true])test(`finalized ${paired?'paired token':'SOL'} fee proves actual PumpSwap trade and exact funded entitlements`,async()=>{
 const context=fixture(paired),proof=await verifyAppTradeReferralReceipt(context);
 assert.equal(proof.finalized,true);assert.equal(proof.balanceDeltaVerified,true);assert.equal(proof.feeRaw,'10000000');
 assert.equal(proof.quoteMint,context.quote.quoteMint);assert.deepEqual(proof.upline,context.quote.upline);
});
for(const [label,mutate] of [
 ['missing trade event',x=>x.transaction.meta.logMessages=[]],
 ['wrong trade identity',x=>x.quote.mint=key(11)],
 ['duplicate quote memo',x=>x.transaction.transaction.message.instructions.push(x.transaction.transaction.message.instructions[0])],
 ['forged treasury transfer',x=>x.transaction.transaction.message.instructions[1].parsed.info.source=key(12)],
 ['net recipient balance mismatch',x=>x.transaction.meta.postBalances[2]++],
 ['outside quote validity',x=>x.transaction.blockTime=500],
 ['altered allocation',x=>x.quote.referralRaw='60001'],
 ['confirmed rather than finalized',x=>x.connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'confirmed',err:null,slot:50}]})]
])test(`receipt rejects ${label}`,async()=>{const context=fixture();mutate(context);await assert.rejects(verifyAppTradeReferralReceipt(context));});
test('paired recipient metadata must prove exact actual mint owner decimals and net credit',async()=>{
 const context=fixture(true);context.transaction.meta.postTokenBalances.at(-1).uiTokenAmount.amount='60001';
 await assert.rejects(verifyAppTradeReferralReceipt(context),/balance delta/i);
});
test('receipt ledger credits a quote and signature once; unproven public hints never persist',async()=>{
 const context=fixture(),state={appTradeReferralQuotes:{[context.quote.id]:context.quote}};
 const store={read:async()=>structuredClone(state),update:async fn=>fn(state)};
 const service=createAppTradeReferralService({...context,store,cluster:'devnet'});
 const first=await service.record({quoteId:context.quote.id,signature:context.signature});
 assert.deepEqual(await service.record({quoteId:context.quote.id,signature:context.signature}),first);
 assert.equal(Object.keys(state.appTradeReferralReceipts).length,1);
 await assert.rejects(service.record({quoteId:context.quote.id,signature:'2'.repeat(88)}),/another trade/i);
 state.appTradeReferralQuotes.other={...context.quote,id:'other'};
 await assert.rejects(service.record({quoteId:'other',signature:context.signature}),/another quote/i);
 const bad=fixture();bad.transaction.meta.logMessages=[];
 const empty={appTradeReferralQuotes:{[bad.quote.id]:bad.quote}},badService=createAppTradeReferralService({...bad,cluster:'devnet',
  store:{read:async()=>structuredClone(empty),update:async fn=>fn(empty)}});
 await assert.rejects(badService.record({quoteId:bad.quote.id,signature:bad.signature}));
 assert.equal(empty.appTradeReferralReceipts,undefined);
});
test('permanent semantic receipt errors have a stable code while RPC gaps remain retryable',async()=>{
 const invalid=fixture();invalid.transaction.meta.logMessages=[];
 await assert.rejects(verifyAppTradeReferralReceipt(invalid),error=>error.status===409&&error.code==='INVALID_APP_TRADE_REFERRAL_RECEIPT');
 const gap=fixture();gap.connection.getParsedTransaction=async()=>null;
 await assert.rejects(verifyAppTradeReferralReceipt(gap),error=>error.status===503&&error.code!=='INVALID_APP_TRADE_REFERRAL_RECEIPT');
 const transport=fixture(),upstream=Error('RPC timed out');transport.connection.getParsedTransaction=async()=>{throw upstream;};
 await assert.rejects(verifyAppTradeReferralReceipt(transport),error=>error===upstream&&!error.code);
});
test('paired referral funding must reach the exact canonical ATA used for claims',async()=>{
 const context=fixture(true),message=context.transaction.transaction.message;
 message.accountKeys[6].pubkey=new PublicKey(key(7));message.instructions[2].parsed.info.destination=key(7);
 await assert.rejects(verifyAppTradeReferralReceipt(context),error=>error.code==='INVALID_APP_TRADE_REFERRAL_RECEIPT'&&/associated|canonical|account/i.test(error.message));
});
for(const accountIndex of [4,5])test(`paired fee account ${accountIndex} must use the actual mint program canonical ATA`,async()=>{
 const context=fixture(true),message=context.transaction.transaction.message,auxiliary=key(accountIndex+20);
 const original=String(message.accountKeys[accountIndex].pubkey);message.accountKeys[accountIndex].pubkey=new PublicKey(auxiliary);
 for(const instruction of message.instructions)if(instruction.parsed?.info){
  if(instruction.parsed.info.source===original)instruction.parsed.info.source=auxiliary;
  if(instruction.parsed.info.destination===original)instruction.parsed.info.destination=auxiliary;
 }
 await assert.rejects(verifyAppTradeReferralReceipt(context),error=>error.code==='INVALID_APP_TRADE_REFERRAL_RECEIPT');
});
test('a frozen independently verified noncanonical PumpSwap pool earns fees without relaxing other wallet callers',async()=>{
 const context=fixture(),program=getPumpAmmProgram({}),mint=new PublicKey(context.quote.mint),creator=new PublicKey(context.quote.trader);
 const pool=poolPda(1,creator,mint,NATIVE_MINT),event=program.coder.events.decode(context.transaction.meta.logMessages[1].slice('Program data: '.length));
 event.data.pool=pool;const layout=program.coder.events.layouts.get('buyEvent'),data=Buffer.alloc(4096),length=layout.layout.encode(event.data,data);
 context.transaction.meta.logMessages[1]='Program data: '+Buffer.concat([Buffer.from(layout.discriminator),data.subarray(0,length)]).toString('base64');
 const read=allowedPools=>walletTradeRows({transaction:context.transaction,reference:{signature:context.signature,slot:50,confirmationStatus:'finalized'},wallet:context.quote.trader,
  decodePoolEvent:program.coder.events.decode.bind(program.coder.events),anyQuote:true,...(allowedPools?{allowedPools}:{})});
 assert.ok(read().every(row=>row.route!=='pool'));
 const poolData=await program.coder.accounts.encode('pool',{poolBump:pool.toBytes()[0],index:1,creator,baseMint:mint,quoteMint:NATIVE_MINT,lpMint:new PublicKey(key(12)),
  poolBaseTokenAccount:new PublicKey(key(13)),poolQuoteTokenAccount:new PublicKey(key(14)),lpSupply:new BN(10),coinCreator:creator,
  isMayhemMode:false,isCashbackCoin:false,virtualQuoteReserves:new BN(0),creatorFeeBps:new BN(0),canEditCreatorFee:false});
 context.connection.getAccountInfo=async()=>({owner:PUMP_AMM_PROGRAM_ID,data:poolData});context.quote.poolAddress=String(pool);
 assert.ok(read([{poolAddress:String(pool),mint:String(mint),quoteMint:key(19)}]).every(row=>row.route!=='pool'));
 assert.equal(read([{poolAddress:String(pool),mint:String(mint),quoteMint:String(NATIVE_MINT)}])[0].poolAddress,String(pool));
 assert.equal((await verifyAppTradeReferralReceipt(context)).finalized,true);
 const state={referrals:{attributions:{}}},service=createAppTradeReferralService({store:{read:async()=>structuredClone(state),update:async fn=>fn(state)},
  connection:context.connection,cluster:'devnet',treasury:context.quote.treasury,referralSigner:()=>Keypair.fromSeed(new Uint8Array(32).fill(4)),
  readPolicy:async()=>({split:APPROVED_PROTOCOL_FEE_SPLIT,revision:1,tradeBps:100}),now:()=>100000});
 const input={trader:context.quote.trader,mint:context.quote.mint,side:'buy',quoteMint:String(NATIVE_MINT),quoteDecimals:9,quoteAmountRaw:'1000000000',poolAddress:String(pool)};
 assert.equal((await service.quote(input)).poolAddress,String(pool));
 await assert.rejects(service.quote({...input,mint:key(15)}),error=>error.code==='INVALID_APP_TRADE_REFERRAL_RECEIPT');
 assert.equal(Object.keys(state.appTradeReferralQuotes).length,1);
 context.connection.getAccountInfo=async()=>({owner:SystemProgram.programId,data:poolData});
 await assert.rejects(verifyAppTradeReferralReceipt(context),error=>error.code==='INVALID_APP_TRADE_REFERRAL_RECEIPT');
});
