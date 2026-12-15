import {createRequire} from 'node:module';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {getPumpAmmProgram,PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import bs58 from 'bs58';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../../distribution-policy.js';
import {createTradeReferralPolicy,allocateTradeReferralFee} from '../../app-trade-referrals.js';
import {sourceKey} from './devnet-generation-source-fixture.mjs';
const BN=createRequire(import.meta.url)('bn.js');
// Plain labels are only for negative insertion probes. Positive membership
// fixtures always call tradeEventFixture and the actual owned quote producer.
export function plainTradeEventFixture(f,{slot=532838800,id='11111111-1111-4111-8111-111111111111',seed=21,originalQuote=null}={}){
 const trader=sourceKey(1),treasury=sourceKey(3),referralVault=sourceKey(4),mint=sourceKey(8),quoteMint=originalQuote?.quoteMint||String(NATIVE_MINT),at=originalQuote?Math.floor(Date.parse(originalQuote.createdAt)/1000)+1:1800000000,descriptor=f.generation.publicDescriptor();
 const policy=createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT),upline=[sourceKey(2)],signature=bs58.encode(new Uint8Array(64).fill(seed));
 const quote=originalQuote||{id,cluster:'devnet',trader,treasury,referralVault,mint,side:'buy',quoteMint,quoteDecimals:9,quoteAmountRaw:'1000000000',tradeBps:100,policy,policyRevision:1,upline,...allocateTradeReferralFee({feeRaw:'10000000',trader,upline,policy}),createdAt:new Date(at*1000-1000).toISOString(),expiresAt:new Date(at*1000+300000).toISOString(),generationBinding:{version:1,generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest},createdUnderRuntimeReleaseDigest:descriptor.runtimeReleaseDigest};
 const program=getPumpAmmProgram({}),type=program.idl.types.find(row=>row.name==='buyEvent'),event={};
 for(const field of type.type.fields)event[field.name]=field.type==='pubkey'?new PublicKey(sourceKey(10)):field.type==='bool'?false:field.type==='string'?'buy':new BN(0);
 Object.assign(event,{user:new PublicKey(trader),pool:canonicalPumpPoolPda(new PublicKey(mint),new PublicKey(quoteMint)),baseAmountOut:new BN(1000),userQuoteAmountIn:new BN(1000000000),poolBaseTokenReserves:new BN(1000000),poolQuoteTokenReserves:new BN(1000000000)});
 const layout=program.coder.events.layouts.get('buyEvent'),buffer=Buffer.alloc(4096),size=layout.layout.encode(event,buffer),encoded=Buffer.concat([Buffer.from(layout.discriminator),buffer.subarray(0,size)]).toString('base64'),accounts=[trader,treasury,referralVault,mint,sourceKey(5),sourceKey(6),sourceKey(7)];
 const balance=amount=>({accountIndex:3,owner:trader,mint,uiTokenAmount:{amount,decimals:6}});
 const memo={programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),parsed:'app-trade-referrals:'+id};
 const transfers=[treasury,referralVault].map((destination,index)=>({programId:SystemProgram.programId,parsed:{type:'transfer',info:{source:trader,destination,lamports:index?60000:9940000}}}));
 const transaction={slot,blockTime:at,transaction:{signatures:[signature],message:{accountKeys:accounts.map((pubkey,index)=>({pubkey:new PublicKey(pubkey),signer:index===0})),instructions:[memo,...transfers]}},meta:{err:null,fee:5000,preBalances:accounts.map(()=>100000000),postBalances:[89995000,109940000,100060000,100000000,100000000,100000000,100000000],preTokenBalances:[balance('0')],postTokenBalances:[balance('1000')],logMessages:[`Program ${PUMP_AMM_PROGRAM_ID} invoke [1]`,`Program data: ${encoded}`,`Program ${PUMP_AMM_PROGRAM_ID} success`]}};
 if(quoteMint!==String(NATIVE_MINT)){
  const program=quote.quoteTokenProgram?new PublicKey(quote.quoteTokenProgram):TOKEN_PROGRAM_ID;
  const owners=[trader,treasury,referralVault],atas=owners.map(owner=>getAssociatedTokenAddressSync(new PublicKey(quoteMint),new PublicKey(owner),true,program));
  const {message}=transaction.transaction;
  message.accountKeys.splice(4,3,...atas.map(pubkey=>({pubkey,signer:false})));
  message.instructions=[memo,...atas.slice(1).map((destination,i)=>({programId:program,parsed:{type:'transferChecked',info:{
   source:String(atas[0]),destination:String(destination),authority:trader,mint:quoteMint,tokenAmount:{amount:i?'60000':'9940000',decimals:6}}}}))];
  transaction.meta.postBalances=[...transaction.meta.preBalances];transaction.meta.postBalances[0]-=5000;
  for(const [field,amounts]of [['preTokenBalances',['5000000000','0','0']],['postTokenBalances',['3990000000','9940000','60000']]])
   transaction.meta[field].push(...owners.map((owner,i)=>({accountIndex:4+i,owner,mint:quoteMint,programId:String(program),uiTokenAmount:{amount:amounts[i],decimals:6}})));
 }
 f.transactions.set(signature,transaction);f.clock.slot=Math.max(f.clock.slot,slot+1);return {quote,signature,transaction};
}
export async function tradeEventFixture(f,options={}){
 const quote=await f.generation.prepareTradeFeeQuote({trader:sourceKey(1),mint:sourceKey(8),side:'buy',quoteMint:String(NATIVE_MINT),quoteDecimals:9,quoteAmountRaw:'1000000000'});
 return plainTradeEventFixture(f,{...options,slot:options.slot??Math.max(532838800,f.clock.slot+100),id:quote.id,originalQuote:quote});
}
