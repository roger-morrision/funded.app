// Synthetic Token-2022 escrow and finalized bank effects for isolated QA.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import bs58 from 'bs58';
import {developerLockAddresses} from '../../developer-token-lock.js';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';

function account(owner,data,lamports=1000){return {owner,executable:false,data,lamports};}
function token(mint,owner,amount){
 const data=Buffer.alloc(165);mint.toBuffer().copy(data);owner.toBuffer().copy(data,32);
 data.writeBigUInt64LE(amount,64);data[108]=1;return account(TOKEN_2022_PROGRAM_ID,data);
}
function balance(keys,address,mint,owner,amount){
 const accountIndex=keys.indexOf(String(address));assert(accountIndex>=0);
 return {accountIndex,owner:String(owner),mint:String(mint),programId:String(TOKEN_2022_PROGRAM_ID),uiTokenAmount:{amount:String(amount),decimals:6}};
}
export function addStandardDeveloperEscrow({accounts,transaction,keys,program,mint,creator,amount,reserveAmount}){
 const {meta,blockTime}=transaction,a=developerLockAddresses({mint,creator,programId:program}),data=Buffer.alloc(105);
 Buffer.from('c9e00b0c19713f1d','hex').copy(data);mint.toBuffer().copy(data,8);creator.toBuffer().copy(data,40);
 data.writeBigUInt64LE(amount,72);data.writeBigInt64LE(BigInt(blockTime),80);data.writeBigInt64LE(BigInt(blockTime+300),88);data[104]=a.bump;
 accounts.set(String(a.lock),account(program,data));accounts.set(String(a.vault),token(mint,a.lock,amount));accounts.set(String(a.source),token(mint,creator,0n));
 for(const address of [a.lock,a.vault,a.source]){
  const n=keys.indexOf(String(address));assert(n>=0);meta.preBalances[n]=0;meta.postBalances[n]=1000;
 }
 meta.postTokenBalances[0].programId=String(TOKEN_2022_PROGRAM_ID);
 meta.postTokenBalances.push(balance(keys,a.vault,mint,a.lock,amount),balance(keys,a.source,mint,creator,0n));
 const trade={};
 for(const {name,type} of pumpIdl.types.find(t=>t.name==='TradeEvent').type.fields){
  trade[name.replace(/_([a-z])/g,(_,x)=>x.toUpperCase())]=type==='pubkey'?PublicKey.default:type==='bool'?false:type==='string'?'':type.vec?[]:new BN(0);
 }
 Object.assign(trade,{mint,user:creator,isBuy:true,tokenAmount:new BN(String(amount+reserveAmount)),solAmount:new BN(1000000),timestamp:new BN(blockTime)});
 const layout=PUMP_SDK.offlinePumpProgram.coder.events.layouts.get('tradeEvent'),buffer=Buffer.alloc(2048),length=layout.layout.encode(trade,buffer);
 const encoded=Buffer.concat([Buffer.from(pumpIdl.events.find(e=>e.name==='TradeEvent').discriminator),buffer.subarray(0,length)]).toString('base64');
 meta.logMessages.push('Program '+PUMP_PROGRAM_ID+' invoke [1]','Program data: '+encoded,'Program '+PUMP_PROGRAM_ID+' success');
}

export function landStandardDeveloperRelease(f,bytes,lock){
 const tx=decodeCustodyWire(Buffer.from(bytes).toString('base64')).transaction;
 const signature=bs58.encode(tx.signatures[0]),mint=new PublicKey(lock.mint),creator=new PublicKey(lock.creator);
 const a=developerLockAddresses({mint,creator,programId:lock.programId}),keys=tx.message.staticAccountKeys.map(String),amount=BigInt(lock.amount);
 const balances=()=>keys.map(k=>k===String(f.key.publicKey)?f.native.balance:f.accounts.get(k)?.lamports||0);
 const entries=(debit,credit)=>[balance(keys,a.vault,mint,a.lock,debit),balance(keys,a.source,mint,creator,credit)];
 const preBalances=balances(),preTokenBalances=entries(amount,0n);
 f.accounts.get(String(a.lock)).data.writeBigInt64LE(BigInt(lock.unlockAt),96);
 f.accounts.set(String(a.vault),token(mint,a.lock,0n));f.accounts.set(String(a.source),token(mint,creator,amount));
 f.native.balance-=5000;
 const slot=f.clock.slot+10;
 f.transactions.set(signature,{slot,blockTime:lock.unlockAt,transaction:{message:tx.message,signatures:[signature]},
  meta:{err:null,fee:5000,preBalances,postBalances:balances(),preTokenBalances,postTokenBalances:entries(0n,amount),loadedAddresses:{writable:[],readonly:[]}}});
 f.clock.slot=slot+100;
 return signature;
}

export function observeExternalDeveloperRelease(f){
 const mint=f.input.mint.publicKey,creator=f.input.creator.publicKey,programId=f.registration.pumpFeeRoute?.programId||f.registration.registration?.pumpFeeRoute.programId;
 const a=developerLockAddresses({mint,creator,programId}),lock=f.accounts.get(String(a.lock)).data;
 assert.equal(lock.readBigInt64LE(96),0n);
 const amount=lock.readBigUInt64LE(72),unlockAt=lock.readBigInt64LE(88);
 assert.equal(String(amount),f.developerBaseUnits);
 lock.writeBigInt64LE(unlockAt,96);
 f.accounts.set(String(a.vault),token(mint,a.lock,0n));f.accounts.set(String(a.source),token(mint,creator,amount));
 f.clock.slot+=1000;
 f.connection.getBlockTime=async()=>Number(unlockAt+1n);
}
