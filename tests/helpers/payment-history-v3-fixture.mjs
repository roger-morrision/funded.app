// Synthetic finalized protected V3 bank. Uses the production instruction and
// account verifiers; deterministic public test keys never leave this process.
import {createHash} from 'node:crypto';
import {PublicKey,Transaction,SystemProgram,TransactionInstruction,Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import {deriveMintPolicyV3,deriveMintRouterV3,protocolGrossUnits} from '../../mint-router-v3.js';
import {FEE_ROUTER_POLICY_HASH_HEX,deriveFeeRouter,buildExpectedFeeRouterAccountPrefix} from '../../fee-router.js';
import {buildRewardManifest} from '../../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from '../../server/automatic-reward-chain.mjs';
import {buildV3PolicyApproval,buildV3PolicyDisbursement} from '../../server/v3-policy-builders.mjs';
import {v3DisbursementId} from '../../server/v3-disbursement-id.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {agencyProtocolSplit,deriveAgencyPolicyV3} from '../../agency-mint-router-v3.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
import {xWalletContext,xWalletStageTransaction} from '../../server/x-wallet-reward-proof.mjs';
import {buildDailyBonusSnapshot,dailyBonusManifest} from '../../server/daily-bonus.mjs';

const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58();
const disc=name=>createHash('sha256').update(`account:${name}`).digest().subarray(0,8);
export function paymentHistoryV3Fixture(kind='creator',{agency=false,keyFor=key,sourceSignature='s'.repeat(64),settlementSignature='u'.repeat(64),fundingSignature=null,batchId}={}) {
 const cluster='devnet',mint=keyFor(1),creator=keyFor(3),authority=keyFor(4),programId=keyFor(5);
 const automatic=['holder','x','community'].includes(kind);
 const source=sourceSignature,signature=fundingSignature||(automatic?'v':'t').repeat(64),settled=settlementSignature,amount='12';
 const category={creator:0,operations:1,referral:2,holder:0,x:0,community:5}[kind],beneficiary=category?category+2:automatic?1:0;
 const split=agency?agencyProtocolSplit():{operationsPercent:40,referralLevelPercents:[10,3,2],communityPercent:20,buybackPercent:25};
 const withdrawalId=batchId??v3DisbursementId({creator:'creator-wallet',operations:'operations',referral:'referral-1',holder:'holder-reward',x:'creator-reward',community:'community'}[kind],settled);
 const recipient=automatic?String(rewardAddresses({programId,mint,authority}).vault):creator;
 const input={programId,mint,creator,authority,withdrawalId,category,beneficiary,amount,recipient,split,auto:true,holderAmount:kind==='holder'?12n:0n};
 const built=buildV3PolicyDisbursement(input),approval=category>=1&&category<=4?buildV3PolicyApproval(input):null;
 const message=new Transaction({feePayer:new PublicKey(authority),recentBlockhash:keyFor(9)})
  .add(...(approval?[approval.instruction]:[]),built.instruction).compileMessage();
 const names=message.accountKeys.map(String),pre=names.map(()=>10000000),post=[...pre];
 post[names.indexOf(String(built.vault))]-=Number(amount);post[names.indexOf(recipient)]+=Number(amount);post[0]-=5000;
 const transaction={slot:100,blockTime:1800000000,meta:{err:null,fee:5000,preBalances:pre,postBalances:post},transaction:{signatures:[signature],message}};
 const policy=(agency?deriveAgencyPolicyV3:deriveMintPolicyV3)(programId,mint),data=Buffer.alloc(agency?663:421);
 disc(agency?'MintAgencyPolicyV3':'MintFeePolicyV3').copy(data);new PublicKey(mint).toBuffer().copy(data,8);new PublicKey(creator).toBuffer().copy(data,40);
 new PublicKey(authority).toBuffer().copy(data,72);const units=protocolGrossUnits(split);
 units.forEach((n,i)=>data.writeUInt32LE(n,104+4*i));
 if(agency){
  data.writeBigUInt64LE(10000000n,132);[8000000,...units].forEach((n,i)=>data.writeBigUInt64LE(BigInt(n),140+8*i));
  data.writeBigUInt64LE(12n,204+8*category);data.writeUInt32LE(8000000,268);data.writeBigUInt64LE(category===0?12n:0n,280);
  new PublicKey(keyFor(8)).toBuffer().copy(data,342);data.writeBigUInt64LE(1n,374);data[382]=policy.bump;
  data.writeBigUInt64LE(8000000n,511);data.writeBigUInt64LE(8000000n,559);encodeAgencyRules(DEFAULT_AGENCY_RULES).copy(data,623);
 }else{
  data.writeBigUInt64LE(10000000n,128);[8000000,...units].forEach((n,i)=>data.writeBigUInt64LE(BigInt(n),136+8*i));
  data.writeBigUInt64LE(12n,192+8*category);data[248]=policy.bump;
  data.writeBigUInt64LE(12n,305);data.writeBigUInt64LE(category===1?12n:0n,313);
  const index=kind==='holder'?1:kind==='x'?2:0;
  Buffer.from('FNDPROT1').copy(data,321);data.writeUInt32LE(8000000,329+4*index);data.writeBigUInt64LE(category===0?12n:0n,341+8*index);
  data.writeBigUInt64LE(8000000n,365+8*index);data.writeBigUInt64LE(8000000n,413);
 }
 const receipt=Buffer.alloc(121);disc('MintWithdrawalV3').copy(receipt);Buffer.from(withdrawalId).copy(receipt,8);
 new PublicKey(mint).toBuffer().copy(receipt,40);receipt[72]=category;new PublicKey(recipient).toBuffer().copy(receipt,73);receipt.writeBigUInt64LE(12n,105);
 const account=bytes=>({owner:new PublicKey(programId),executable:false,data:bytes});
 const accounts=new Map([[String(policy.address),account(data)],[String(built.withdrawal),account(receipt)]]);
 if(approval){const bytes=Buffer.alloc(124);disc('MintWithdrawalApprovalV3').copy(bytes);Buffer.from(withdrawalId).copy(bytes,8);
  new PublicKey(mint).toBuffer().copy(bytes,40);bytes[72]=category;bytes[73]=beneficiary;new PublicKey(creator).toBuffer().copy(bytes,74);bytes.writeBigUInt64LE(12n,106);bytes[114]=1;
  accounts.set(String(approval.approval),account(bytes));}
 const row={cluster,status:'finalized',mint,signature,collectionSignature:source,recipient,amount,category,level:1,programId,balanceDeltaVerified:true,protectedPolicy:true,...(automatic?{holderAmount:kind==='holder'?'12':'0'}:{})};
 const plan={cluster,status:'allocated-not-funded',creatorDirected:{walletLamports:automatic?'0':amount,holderLamports:kind==='holder'?amount:'0',xLamports:kind==='x'?amount:'0',xUserId:'123'},protocol:{operationsLamports:amount,communityLamports:amount,referralLamports:[amount,'0','0']}};
 const bucket={creator:'v3CreatorWalletPayout',operations:'v3OperationsPayout',referral:'v3ReferralPayouts',holder:'v3HolderRewardFunding',x:'v3CreatorRewardFunding',community:'v3CommunityFunding'}[kind];
 const router=deriveMintRouterV3(programId,mint),routerData=Buffer.alloc(106);Buffer.from('FUNDMNT3').copy(routerData);routerData[8]=3;
 Buffer.from(FEE_ROUTER_POLICY_HASH_HEX,'hex').copy(routerData,9);new PublicKey(authority).toBuffer().copy(routerData,41);new PublicKey(mint).toBuffer().copy(routerData,73);routerData[105]=router.bump;
 accounts.set(String(router.address),account(routerData));
 const state={launches:{[mint]:{cluster,onchainVerified:true,creator:String(router.address),creatorWallet:creator,pumpFeeRoute:{scope:'per-mint-v3',router:String(router.address),programId,initialAuthority:authority,protocolSplit:split}}},
  collections:{[source]:{cluster,signature:source,mint,router:String(router.address),programId,scope:'per-mint-v3',status:'collected',onchainVerified:true}},
  v3Settlements:{[source]:{cluster,status:'finalized',mint,collectionSignature:source,settlementSignature:settled,allocationPlan:plan,referralUpline:[creator]}},
  [bucket]:{[kind==='referral'?source+':1':source]:row}};
 const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getTransaction:async()=>transaction,getAccountInfo:async address=>accounts.get(String(address))};
 return {state,row,connection,transaction,accounts,built,source,signature,store:{read:async()=>structuredClone(state)},
  options:{cluster,connectionFactory:()=>connection,officialGenesis:async()=>SOLANA_GENESIS.devnet,rewardsStore:{read:async()=>({})}}};
}

export function automaticPaymentHistoryV3Fixture(kind,{bitmap=false,reclaimed=false,walletPaid=false,payoutAmount='12',recipientOverride,manifestOverride,payoutAt=1000,batchId}={}){
 const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),keyFor=walletPaid?n=>String(pair(n).publicKey):key;
 const f=paymentHistoryV3Fixture(kind,{keyFor,batchId}),cluster='devnet',mint=keyFor(1),recipient=recipientOverride||keyFor(2),authority=keyFor(4),programId=keyFor(5);
 let signature='t'.repeat(64);
 const manifest=manifestOverride||buildRewardManifest({cycleId:'ab'.repeat(32),asset:'SOL',allocations:[{recipient,amount:payoutAmount}]}),leaf=manifest.leaves[0];
 const a=rewardAddresses({programId,authority,mint,cycleId:manifest.cycleId,recipient}),reserve=rewardReserveAddress({programId,vault:a.vault,asset:'SOL'});
 const account=data=>({owner:new PublicKey(programId),executable:false,data,lamports:1000});
 const vault=Buffer.alloc(73);disc('RewardVault').copy(vault);new PublicKey(authority).toBuffer().copy(vault,8);new PublicKey(mint).toBuffer().copy(vault,40);
 vault[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),new PublicKey(authority).toBuffer(),new PublicKey(mint).toBuffer()],new PublicKey(programId))[1];
 f.accounts.set(String(a.vault),account(vault));
 const cycle=Buffer.alloc(bitmap?179:174);disc(bitmap?'RewardBitmapCycle':'RewardCycle').copy(cycle);a.vault.toBuffer().copy(cycle,8);
 Buffer.from(manifest.cycleId,'hex').copy(cycle,40);Buffer.from(manifest.root,'hex').copy(cycle,72);cycle.writeBigUInt64LE(BigInt(payoutAmount),136);cycle.writeBigUInt64LE(BigInt(payoutAmount),144);
 cycle.writeBigInt64LE(BigInt(payoutAt),152);cycle.writeBigInt64LE(BigInt(payoutAt),160);cycle.writeUInt32LE(1,168);
 cycle[172]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),a.vault.toBuffer(),Buffer.from(manifest.cycleId,'hex')],new PublicKey(programId))[1];cycle[173]=reclaimed?0:1;
 if(bitmap){cycle.writeUInt32LE(1,174);cycle[178]=1;}f.accounts.set(String(a.cycle),account(cycle));
 const receipt=Buffer.alloc(100);disc('RewardPayment').copy(receipt);a.cycle.toBuffer().copy(receipt,8);new PublicKey(recipient).toBuffer().copy(receipt,40);
 receipt.writeBigUInt64LE(BigInt(payoutAmount),72);receipt.writeUInt32LE(leaf.index,80);receipt.writeBigInt64LE(BigInt(payoutAt+1),84);receipt.writeBigUInt64LE(BigInt(payoutAmount),92);
 if(!bitmap&&!reclaimed)f.accounts.set(String(a.payment),account(receipt));
 const reserveBytes=Buffer.alloc(81);disc('RewardReserve').copy(reserveBytes);a.vault.toBuffer().copy(reserveBytes,8);
 reserveBytes[80]=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),a.vault.toBuffer(),Buffer.alloc(32)],new PublicKey(programId))[1];f.accounts.set(String(reserve),account(reserveBytes));
 const global=Buffer.alloc(74);Buffer.from(buildExpectedFeeRouterAccountPrefix()).copy(global);new PublicKey(authority).toBuffer().copy(global,41);global[73]=deriveFeeRouter(programId).bump;f.accounts.set(String(deriveFeeRouter(programId).address),account(global));
 const data=Buffer.alloc(24);createHash('sha256').update(`global:${bitmap?'payout_bitmap_sol':'payout_reward_sol'}`).digest().subarray(0,8).copy(data);
 data.writeBigUInt64LE(BigInt(payoutAmount),8);data.writeUInt32LE(leaf.index,16);data.writeUInt32LE(leaf.proof.length,20);
 const keys=[new PublicKey(authority),a.vault,reserve,a.cycle,new PublicKey(recipient),...(bitmap?[]:[a.payment]),SystemProgram.programId];
 const message=new Transaction({feePayer:new PublicKey(authority),recentBlockhash:keyFor(9)}).add(new TransactionInstruction({programId:new PublicKey(programId),keys:keys.map((pubkey,i)=>({pubkey,isSigner:i===0,isWritable:i<keys.length-1})),data:Buffer.concat([data,...leaf.proof.map(hex=>Buffer.from(hex,'hex'))])})).compileMessage();
 const names=message.accountKeys.map(String),pre=names.map(k=>!bitmap&&k===String(a.payment)?0:10000000),post=[...pre];
 post[0]-=5000+(bitmap?0:1000);post[names.indexOf(String(a.vault))]-=Number(payoutAmount);post[names.indexOf(recipient)]+=Number(payoutAmount);if(!bitmap)post[names.indexOf(String(a.payment))]+=1000;
 let tx={slot:101,blockTime:payoutAt+1,meta:{err:null,fee:5000,preBalances:pre,postBalances:post},transaction:{signatures:[signature],message}};
 const payment={cluster,status:'paid',amount:payoutAmount,signature,payment:String(bitmap?a.cycle:a.payment),finalized:true,balanceDeltaVerified:true,...(bitmap?{bitmap:true}:{})};
 const fundingSignature=f.row.signature,schedule={id:'direct:x:'+f.source,cluster,kind,asset:'SOL',mint,sourceId:f.source,poolIds:[`v3:${f.source}`],fundingSignature,
  cutoffAt:payoutAt,payoutAt,cycle:String(a.cycle),manifest,payments:{[recipient]:payment},...(kind==='holder'?{remainderAmount:'0'}:{}),...(bitmap?{receiptMode:'bitmap'}:{})};
 const ledger={schedules:{[schedule.id]:schedule},rewardPools:{[`v3:${f.source}`]:{cluster,mint,kind:'holder',asset:'SOL',status:'assigned',scheduleId:schedule.id,amount:'12',fundingSignature,balanceDeltaVerified:true}}};
 f.state.launches[mint].xUserId='123';f.state.launches[mint].feeDistribution={creatorDirected:{recipients:{xAccount:'@current'}}};
 if(kind==='x')f.state.v3XClaims={[f.source]:{cluster,mint,collectionSignature:f.source,xUserId:'123',status:'paid',wallet:recipient,amountLamports:'12',fundingSignature,payment}};
 if(walletPaid){
  const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),programData=PublicKey.findProgramAddressSync([new PublicKey(programId).toBuffer()],loader)[0];
  const body=Buffer.concat([Buffer.alloc(45),Buffer.from('offline native X reward history bank')]);body.writeUInt32LE(3);body.writeBigUInt64LE(1n,4);body[12]=1;new PublicKey(authority).toBuffer().copy(body,13);
  const executable=Buffer.alloc(36);executable.writeUInt32LE(2);programData.toBuffer().copy(executable,4);
  f.accounts.set(programId,{owner:loader,executable:true,data:executable});f.accounts.set(String(programData),{owner:loader,executable:false,data:body});
  const programDataSha256=createHash('sha256').update(body).digest('hex');f.state.launches[mint].pumpFeeRoute.programDataSha256=programDataSha256;
  schedule.feePayerMode='recipient-wallet-v1';schedule.xClaim={wallet:recipient,userId:'123',sourceHash:'b'.repeat(64)};
  const context=xWalletContext(schedule,{programId,authority,programDataSha256}),original=xWalletStageTransaction({plan:schedule,context,phase:'payout',blockhash:keyFor(9)});
  original.sign(pair(2),pair(4));signature=bs58.encode(original.signature);payment.signature=signature;
  const signed=original.compileMessage(),names=signed.accountKeys.map(String),pre=names.map(k=>k===String(a.payment)?0:10000000),post=[...pre];
  post[names.indexOf(recipient)]+=12-10000;post[names.indexOf(authority)]-=1000;post[names.indexOf(String(a.vault))]-=12;post[names.indexOf(String(a.payment))]+=1000;
  tx={slot:101,blockTime:1001,meta:{err:null,fee:10000,preBalances:pre,postBalances:post},transaction:{signatures:original.signatures.map(row=>bs58.encode(row.signature)),message:signed}};
  schedule.xWalletAttempts={payout:{version:1,schema:'x-recipient-wallet-original-v1',phase:'payout',contextHash:context.hash,transactionBase64:original.serialize().toString('base64'),blockhash:original.recentBlockhash,lastValidBlockHeight:999,feeLamports:10000,rentLamports:1000}};
  f.connection.getSignatureStatuses=async()=>({context:{slot:200},value:[{slot:101,confirmationStatus:'finalized',err:null}]});
 }
 f.connection.getTransaction=async sig=>sig===signature?tx:sig===fundingSignature?f.transaction:null;
 f.connection.getAccountInfoAndContext=async(address)=>({context:{slot:200},value:await f.connection.getAccountInfo(address)});
 f.connection.getMultipleAccountsInfoAndContext=async addresses=>({context:{slot:200},value:await Promise.all(addresses.map(address=>f.connection.getAccountInfo(address)))});
 f.connection.getSignaturesForAddress=async()=>[{signature,confirmationStatus:'finalized',err:null}];
 return {...f,tx,payment,schedule,ledger,addresses:a,recipient,options:{...f.options,rewardsStore:{read:async()=>structuredClone(ledger)}}};
}

export function dailyPaymentHistoryV3Fixture({batchId,communityLamports='12'}={}){
 const day='2026-12-01',start=Date.parse(day+'T00:00:00Z')/1000,mint=key(1),creator=key(3);
 const snapshot=buildDailyBonusSnapshot({day,programId:key(5),now:start+86400,collections:[{
  signature:'s'.repeat(64),settlementSignature:'u'.repeat(64),mint,creator,blockTime:start+1,amountLamports:'120',communityLamports,dailyBonusVersion:1,finalized:true}],
  trades:[],coverage:[{mint,complete:true}]});
 const source=snapshot.sources[0],manifest=dailyBonusManifest(snapshot,source);
 const f=automaticPaymentHistoryV3Fixture('community',{recipientOverride:creator,payoutAmount:manifest.totalAmount,manifestOverride:manifest,payoutAt:snapshot.end,batchId});
 f.state.launches[mint].feeDistribution.fixedFunded={communityRewards:{dailyBonus:{version:1}}};
 f.transaction.blockTime=snapshot.end-1;
 f.ledger.schedules={};f.ledger.rewardPools={};
 f.ledger.dailyBonusSnapshots={[day]:{snapshot,payouts:{[f.source]:{
  manifest,fundingSignature:f.row.signature,cycle:f.schedule.cycle,payoutAt:snapshot.end,payments:{[creator]:f.payment}}}}};
 return {...f,snapshot,manifest};
}
