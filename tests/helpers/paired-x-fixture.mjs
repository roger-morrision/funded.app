// Synthetic-only exact-wire/account journey; no live custody or financial acceptance.
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {pairedClaimFixture} from './paired-claim-fixture.mjs';
import {verifyPairedClaimPhase} from '../../server/paired-claim-native-proof.mjs';
import {buildPairedXContext} from '../../server/paired-x-context.mjs';
import {buildPairedClaimTransaction,requirePairedClaimOriginal} from '../../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../../server/paired-claim-costs.mjs';

const key=v=>new PublicKey(v),disc=n=>createHash('sha256').update('account:'+n).digest().subarray(0,8);
const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:a.data.toString('base64')}:null;
export async function pairedXFixture({phase='payout',token2022=false}={}){
 const f=await pairedClaimFixture({kind:'x',token2022}),fundingProof=await verifyPairedClaimPhase(f),derived=buildPairedXContext({intent:f.intent,fundingProof}),c=derived.context,a=c.addresses;
 f.mutate('later-context');const transactions=new Map(),states={};
 const rawConnection=f.connection,connection={...rawConnection,getTransaction:async(s,o)=>transactions.get(s)||rawConnection.getTransaction(s,o),getSignatureStatuses:async ss=>({context:{slot:600},value:await Promise.all(ss.map(async s=>transactions.has(s)?{slot:transactions.get(s).slot,confirmationStatus:'finalized',err:null}:(await rawConnection.getSignatureStatuses([s])).value[0]))})};
 const info=(data,lamports)=>({owner:key(f.intent.programId),executable:false,data,lamports});
 f.accounts.set(a.reserve,null);f.accounts.set(a.cycle,null);f.accounts.set(a.payment,null);f.accounts.set(a.destination,null);
 const make=(kind)=>{
  if(kind==='reserve'){
   const b=Buffer.alloc(81);disc('RewardReserve').copy(b);key(a.vault).toBuffer().copy(b,8);key(f.intent.quoteMint).toBuffer().copy(b,40);b[80]=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),key(a.vault).toBuffer(),key(f.intent.quoteMint).toBuffer()],key(f.intent.programId))[1];f.accounts.set(a.reserve,info(b,1081));
  }else if(kind==='cycle'){
   const b=Buffer.alloc(174);disc('RewardCycle').copy(b);key(a.vault).toBuffer().copy(b,8);Buffer.from(c.cycleId,'hex').copy(b,40);Buffer.from(c.root,'hex').copy(b,72);key(f.intent.quoteMint).toBuffer().copy(b,104);b.writeBigUInt64LE(100n,136);b.writeBigInt64LE(BigInt(c.cutoffAt),152);b.writeBigInt64LE(BigInt(c.payoutAt),160);b.writeUInt32LE(1,168);b[172]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),key(a.vault).toBuffer(),Buffer.from(c.cycleId,'hex')],key(f.intent.programId))[1];b[173]=1;f.accounts.set(a.cycle,info(b,1174));f.accounts.get(a.reserve).data.writeBigUInt64LE(100n,72);
  }else{
   const b=Buffer.alloc(100);disc('RewardPayment').copy(b);key(a.cycle).toBuffer().copy(b,8);key(f.intent.wallet).toBuffer().copy(b,40);b.writeBigUInt64LE(100n,72);b.writeBigInt64LE(5n,84);b.writeBigUInt64LE(100n,92);f.accounts.set(a.payment,info(b,1100));f.accounts.get(a.cycle).data.writeBigUInt64LE(100n,144);f.accounts.get(a.reserve).data.writeBigUInt64LE(0n,72);
   const dest=Buffer.from(f.accounts.get(a.vaultToken).data);key(f.intent.wallet).toBuffer().copy(dest,32);dest.writeBigUInt64LE(100n,64);f.accounts.set(a.destination,{owner:key(f.intent.tokenProgram),executable:false,lamports:1000+dest.length,data:dest});f.accounts.get(a.vaultToken).data.writeBigUInt64LE(0n,64);
  }
 };
 for(const kind of ['reserve','cycle','payout']){
  const before={...structuredClone(f.before),slot:400,networkFeeLamports:'5000',rentExempt:[81,100,165,170,174].map(space=>({space,lamports:String(1000+space)})),accounts:Object.fromEntries([...f.accounts].map(([addr,value])=>[addr,snapshot(value)])),pairedX:{...derived,fundingBefore:structuredClone(f.before),fundingOriginal:structuredClone(f.original)}};delete before.pairedX.plan;
  const tx=buildPairedClaimTransaction({intent:f.intent,phase:kind,before});tx.sign(f.keys.authority);const original={transactionBase64:tx.serialize().toString('base64')},parsed=requirePairedClaimOriginal({intent:f.intent,phase:kind,before,original});for(const k of ['messageHash','wireHash','signature'])original[k]=parsed[k];
  const quote=quotePairedClaimCosts({intent:f.intent,phase:kind,before}),message=tx.compileMessage(),keys=message.accountKeys.map(String),preBalances=keys.map(addr=>Number(before.accounts[addr]?.lamports||1000)),postBalances=[...preBalances];
  for(const r of quote.rentItems){const n=keys.indexOf(r.address);preBalances[n]=0;postBalances[n]=Number(r.lamports);postBalances[keys.indexOf(r.payer)]-=Number(r.lamports);}postBalances[keys.indexOf(f.intent.authority)]-=5000;
  const balance=(addr,owner,amount)=>({accountIndex:keys.indexOf(addr),mint:f.intent.quoteMint,owner,programId:f.intent.tokenProgram,uiTokenAmount:{amount:String(amount),decimals:f.intent.decimals}});
  const n=['reserve','cycle','payout'].indexOf(kind),native={slot:450+n*10,blockTime:3+n,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:5000,preBalances,postBalances,loadedAddresses:{writable:[],readonly:[]},preTokenBalances:kind==='reserve'?[]:[balance(a.vaultToken,a.vault,100)],postTokenBalances:kind==='reserve'?[]:kind==='cycle'?[balance(a.vaultToken,a.vault,100)]:[balance(a.vaultToken,a.vault,0),balance(a.destination,f.intent.wallet,100)]}};
  make(kind);transactions.set(original.signature,native);states[kind]={intent:f.intent,phase:kind,before,original,expectedContext:f.expectedContext,connection,transaction:tx,native,accounts:f.accounts,keys:f.keys,context:c,plan:derived.plan,funding:f,pins:{generationId:f.intent.generationId,intentHash:c.intentHash,phase:kind,wireHash:original.wireHash,signature:original.signature}};
  if(kind===phase)break;
 }
 return{...states[phase],states,transactions};
}
