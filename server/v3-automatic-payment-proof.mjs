import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey,SystemProgram,ComputeBudgetProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {deriveMintRouterV3,verifyMintRouterV3Account} from '../mint-router-v3.js';
import {verifyRewardProof,buildRewardManifest} from '../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from './automatic-reward-chain.mjs';
import {readCommittedRewardContext} from './reward-committed-context.mjs';
import {parsePayment} from './reward-account-codec.mjs';
import {bitmapPaid,rewardDiscriminator} from './reward-rent.mjs';
import {findRewardPayout,rewardPayoutProof} from './reward-payout-evidence.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';
import {loadRowFunding} from './v3-batch-funding.mjs';
import {checkHistoryFundingBatch,checkHistoryFundingProof} from './v3-history-funding.mjs';
import {holderFunding,creatorRewardHolderLamports,expectedCreatorRewardAmount} from './v3-reward-funding-records.mjs';
import {v3SourceAllocation,residualDisbursementId} from './v3-residual-source.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {v3PaymentAuthority} from './v3-payment-authority.mjs';
import {xClaimPayoutExpectation} from './v3-x-claim-batch.mjs';
import {verifyHolderCarry} from './holder-carry.mjs';
import {xWalletContext,verifyXWalletReceipt,X_WALLET_FEE_MODE} from './x-wallet-reward-proof.mjs';
import {reviewedMainnetManifest} from '../mainnet-program.js';
import {readProgramDataEvidence} from './program-data-evidence.mjs';
import {deriveFeeRouter,buildExpectedFeeRouterAccountPrefix} from '../fee-router.js';
import {routerHeaderLength} from '../protocol-guard.js';

const key=value=>new PublicKey(value),name=value=>String(key(value));
const address=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const safe=n=>Number.isSafeInteger(n)&&n>=0;

function sources(state,schedule,cluster){
 const keys=schedule.kind==='holder'?schedule.poolIds?.map(id=>{
  assert(typeof id==='string'&&id.startsWith('v3:'));return id.slice(3);
 }):schedule.batch?.sources?.map(row=>row.source)||[schedule.sourceId];
 assert(Array.isArray(keys)&&keys.length>0&&new Set(keys).size===keys.length);
 return keys.map(sourceKey=>{
  const identity=v3SourceAllocation(state,sourceKey),source=identity.collectionSignature;
  const dedicatedHolder=schedule.kind==='holder'&&Boolean(state.v3HolderRewardFunding?.[sourceKey]);
  const funding=schedule.kind==='holder'?holderFunding(state,sourceKey):state.v3CreatorRewardFunding?.[sourceKey];
  const batch=checkHistoryFundingBatch({state,cluster,kind:dedicatedHolder?'holder-reward':'creator-reward',row:funding});
  return {...identity,collection:state.collections?.[source],settlement:state.v3Settlements?.[source],
   funding,dedicatedHolder,fundingMembers:batch.members,claim:state.v3XClaims?.[sourceKey]};
 });
}

// Versioned exact inputs prevent a durable balance-only proof from being reused
// after this verifier, a funding source, a native namespace or a manifest changes.
export function automaticPaymentProofIdentity({state,ledger,schedule,recipient,payment,cluster}){
 return createHash('sha256').update(JSON.stringify({verifier:'v3-native-automatic-v1',cluster,schedule,recipient,payment,
  launch:state.launches?.[schedule.mint],sources:sources(state,schedule,cluster),
  pools:schedule.poolIds?.map(id=>ledger.rewardPools?.[id]),
  carrySources:Object.values(schedule.carry?.in||{}).flat().map(item=>ledger.schedules?.[item.scheduleId]?.carry??null)})).digest('hex');
}

function exactNativeTransfer(tx,{program,authority,addresses,manifest,leaf,bitmap,expectedSignature}){
 assert(tx?.meta?.err===null&&tx.transaction.signatures?.[0]===expectedSignature
  &&Number.isSafeInteger(tx.slot)&&tx.slot>0&&Number.isSafeInteger(tx.blockTime)&&tx.blockTime>0);
 const message=tx.transaction.message,keys=[...(message.accountKeys||message.staticAccountKeys||[]),
  ...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])].map(name);
 assert(new Set(keys).size===keys.length&&message.header?.numRequiredSignatures===1&&keys[0]===authority);
 const pre=tx.meta.preBalances,post=tx.meta.postBalances,fee=tx.meta.fee;
 assert(Array.isArray(pre)&&pre.length===keys.length&&post?.length===keys.length
  &&pre.every(safe)&&post.every(safe)&&Number.isSafeInteger(fee)&&fee>0);
 const deltas=new Map(keys.map(k=>[k,0n])),add=(k,n)=>{assert(deltas.has(String(k)));deltas.set(String(k),deltas.get(String(k))+n);};
 add(authority,-BigInt(fee));const seen=new Set();let target=false;
 for(const ix of message.instructions||message.compiledInstructions||[]){
  const pid=keys[ix.programIdIndex];if(pid===String(ComputeBudgetProgram.programId))continue;
  assert(pid===program,'A reward receipt cannot contain an unrelated native operation.');
  const actual=Array.from(ix.accounts||ix.accountKeyIndexes||[],index=>keys[index]);
  const bytes=Buffer.from(typeof ix.data==='string'?bs58.decode(ix.data):ix.data||[]);
  assert(bytes.length>=24&&bytes.subarray(0,8).equals(rewardDiscriminator('global',bitmap?'payout_bitmap_sol':'payout_reward_sol')));
  const member=manifest.leaves.find(row=>row.index===bytes.readUInt32LE(16)&&row.recipient===actual[4]);
  assert(member&&!seen.has(member.index));seen.add(member.index);
  const derived=rewardAddresses({programId:program,authority:addresses.originalAuthority,mint:addresses.mint,cycleId:manifest.cycleId,recipient:member.recipient});
  const expected=[authority,String(addresses.vault),String(addresses.reserve),String(addresses.cycle),member.recipient,
   ...(bitmap?[]:[String(derived.payment)]),String(SystemProgram.programId)];
  const head=Buffer.alloc(24);rewardDiscriminator('global',bitmap?'payout_bitmap_sol':'payout_reward_sol').copy(head);
  head.writeBigUInt64LE(BigInt(member.amount),8);head.writeUInt32LE(member.index,16);head.writeUInt32LE(member.proof.length,20);
  assert(isDeepStrictEqual(actual,expected)&&bytes.equals(Buffer.concat([head,...member.proof.map(hex=>Buffer.from(hex,'hex'))])));
  assert(verifyRewardProof({cycleId:manifest.cycleId,asset:'SOL',...member,root:manifest.root}));
  add(addresses.vault,-BigInt(member.amount));add(member.recipient,BigInt(member.amount));
  if(!bitmap){const index=keys.indexOf(String(derived.payment));assert(pre[index]===0&&post[index]>0);
   add(derived.payment,BigInt(post[index]));add(authority,-BigInt(post[index]));}
  if(member.index===leaf.index&&member.recipient===leaf.recipient)target=true;
 }
 assert(target&&keys.every((k,i)=>BigInt(post[i])-BigInt(pre[i])===deltas.get(k)), 'Native reward fee, rent and principal deltas differ.');
 assert(rewardPayoutProof(tx,{program:key(program),cycle:addresses.cycle,vault:addresses.vault,manifest,leaf,bitmap}), 'Reward Merkle payout is unavailable.');
 return {amountLamports:Number(leaf.amount),actualReceivedLamports:post[keys.indexOf(leaf.recipient)]-pre[keys.indexOf(leaf.recipient)],
  feeLamports:fee,feePayer:keys[0],recipientRentLamports:!bitmap&&leaf.recipient===authority?post[keys.indexOf(String(addresses.payment))]:0};
}

// Read-only composition of the production V3 funding and native reward receipt
// verifiers. No writer factory or authority grant is constructed.
export async function loadV3AutomaticPayment({connection,state,ledger,schedule,recipient,payment,cluster}){
 const launch=state.launches?.[schedule.mint],route=launch?.pumpFeeRoute,program=route?.programId;
 const router=String(deriveMintRouterV3(program,schedule.mint).address);
 assert(route.scope==='per-mint-v3'&&route.router===router&&launch.creator===router&&address.test(launch.creatorWallet));
 assert((await verifyMintRouterV3Account({connection,programId:program,mint:schedule.mint,initialAuthority:route.initialAuthority})).verified);
 const members=sources(state,schedule,cluster),manifest=schedule.manifest,leaf=manifest?.leaves?.find(row=>row.recipient===recipient);
 assert(leaf&&manifest.asset==='SOL'&&payment.amount===leaf.amount&&/^[1-9]\d*$/.test(leaf.amount)
  &&BigInt(leaf.amount)<=BigInt(Number.MAX_SAFE_INTEGER)&&verifyRewardProof({cycleId:manifest.cycleId,asset:'SOL',...leaf,root:manifest.root}));
 assert(isDeepStrictEqual(manifest,buildRewardManifest({cycleId:manifest.cycleId,asset:'SOL',allocations:manifest.leaves})), 'Frozen reward manifest differs.');
 const vaultInfo=await connection.getAccountInfo(key(members[0].funding.recipient),'finalized');
 assert(vaultInfo?.owner?.equals(key(program))&&vaultInfo.executable===false&&vaultInfo.data.length===73
  &&vaultInfo.data.subarray(0,8).equals(rewardDiscriminator('account','RewardVault')));
 const originalAuthority=name(vaultInfo.data.subarray(8,40));
 const addresses=rewardAddresses({programId:program,authority:originalAuthority,mint:schedule.mint,cycleId:manifest.cycleId,recipient});
 addresses.reserve=rewardReserveAddress({programId:program,vault:addresses.vault,asset:'SOL'});
 addresses.originalAuthority=originalAuthority;addresses.mint=schedule.mint;
 assert(members[0].funding.recipient===String(addresses.vault)&&schedule.cycle===String(addresses.cycle));
 let tx,paidSignature=payment.signature;
 if(paidSignature){assert(signature.test(paidSignature));tx=await connection.getTransaction(paidSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});}
 else{
  const recovered=await findRewardPayout(connection,{program,cycle:addresses.cycle,vault:addresses.vault,payment:addresses.payment,manifest,leaf,bitmap:payment.bitmap===true||schedule.receiptMode==='bitmap'});
  paidSignature=recovered.signature;tx=await connection.getTransaction(paidSignature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 }
 assert(signature.test(paidSignature));const authority=v3PaymentAuthority(tx,program);assert(address.test(authority||''));
 // Current operator admission and a historical transaction's signer are distinct
 // facts after a handoff. Read the current header without changing the original.
 const global=deriveFeeRouter(program),header=await connection.getAccountInfo(global.address,'finalized');
 assert(header?.owner?.equals(key(program))&&header.executable===false&&header.data.length===routerHeaderLength(cluster)
  &&Buffer.from(header.data.subarray(0,41)).equals(Buffer.from(buildExpectedFeeRouterAccountPrefix()))&&header.data[73]===global.bump);
 const currentAuthority=name(header.data.subarray(41,73));
 const context=await readCommittedRewardContext({connection,programId:program,currentAuthority,plan:schedule,cluster,recipient,
  expectedProgramDataSha256:cluster==='mainnet-beta'?reviewedMainnetManifest()?.programDataSha256:route.programDataSha256,readOnlyRecovery:true});
 assert(context.vault.equals(addresses.vault)&&String(context.originalAuthority)===originalAuthority);
 let totalX=0n,totalHolder=0n;
 for(const member of members){
  const {funding,collection,settlement,allocation}=member,source=member.collectionSignature;
  assert(collection?.router===router&&collection.mint===schedule.mint&&collection.signature===source);
  assert(funding?.recipient===String(addresses.vault)&&funding.category===0&&funding.programId===program&&funding.mint===schedule.mint);
  const directed=allocation.creatorDirected,holder=creatorRewardHolderLamports(funding,directed);
  const amount=schedule.kind==='holder'&&member.dedicatedHolder?directed.holderLamports:String(expectedCreatorRewardAmount(funding,directed));
  assert(funding.amount===amount);
  if(schedule.kind==='holder'){
   if(!member.dedicatedHolder)assert(!funding.batch&&holder>0n&&holder===BigInt(directed.holderLamports)
    &&BigInt(funding.amount)===BigInt(directed.xLamports)+holder,'Combined transfer lacks the allocated holder share.');
   const pool=ledger.rewardPools?.[`v3:${member.ledgerKey}`];
   assert(pool?.amount===directed.holderLamports&&pool.scheduleId===schedule.id&&pool.status==='assigned'&&pool.asset==='SOL'&&pool.kind==='holder');
   totalHolder+=BigInt(directed.holderLamports);
  }
  else{assert(member.claim?.amountLamports===directed.xLamports&&member.claim.wallet===recipient&&member.claim.fundingSignature===funding.signature);totalX+=BigInt(directed.xLamports);}
  const fundingTx=await connection.getTransaction(funding.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  const fundAuthority=v3PaymentAuthority(fundingTx,program);assert(address.test(fundAuthority||''));
  assert(rewardAddresses({programId:program,authority:fundAuthority,mint:schedule.mint}).vault.equals(addresses.vault));
  const kind=schedule.kind==='holder'&&member.dedicatedHolder?'holder-reward':'creator-reward';
  const withdrawalId=member.residualPlanHash?residualDisbursementId(kind,settlement.settlementSignature,member.residualPlanHash):v3DisbursementId(kind,settlement.settlementSignature);
  const proof=await loadRowFunding(loadFinalizedV3RewardFunding,funding,{connection,cluster,transaction:fundingTx,signature:funding.signature,
   programId:program,mint:schedule.mint,authority:fundAuthority,creator:launch.creatorWallet,initialAuthority:route.initialAuthority,
   withdrawalId,category:0,amount,recipient:String(addresses.vault),split:route.protocolSplit,protectedPolicy:funding.protectedPolicy===true,beneficiary:1,
   holderAmount:schedule.kind==='holder'&&member.dedicatedHolder?BigInt(amount):holder},source);
  assert(proof?.balanceDeltaVerified&&proof.signature===funding.signature&&proof.recipient===String(addresses.vault)
   &&proof.amount===funding.amount&&proof.slot<=tx.slot);
  checkHistoryFundingProof(member.fundingMembers,proof);
 }
 if(schedule.kind==='x'){
  const expected=xClaimPayoutExpectation(members[0].ledgerKey,members[0].claim,schedule);
  assert(expected.ok&&expected.total===String(totalX)&&manifest.totalAmount===String(totalX)&&manifest.leaves.length===1
   &&schedule.fundingSignature===expected.fundingSignature);
 }else{
  // Carried shares: earlier schedules' held-back shares paid here, and this schedule's own held back in its remainder.
  const carry=verifyHolderCarry({schedule,schedules:ledger.schedules,manifest});
  assert(/^(0|[1-9]\d*)$/.test(String(schedule.remainderAmount))&&BigInt(schedule.remainderAmount)>=carry.outTotal
   &&BigInt(manifest.totalAmount)+BigInt(schedule.remainderAmount)===totalHolder+carry.inTotal,'Holder manifest and remainder differ from proved source funding.');
 }
 const saved=context.record,bitmap=Boolean(saved.bitmap);
 assert(BigInt(saved.distributedAmount)>=BigInt(leaf.amount)&&BigInt(saved.distributedAmount)<=BigInt(manifest.totalAmount));
 assert(payment.payment===(bitmap?String(addresses.cycle):String(addresses.payment)));
 if(bitmap)assert(bitmapPaid(saved.bitmap,leaf.index));
 else if(context.paymentInfo){
  const record=parsePayment(context.paymentInfo);
  assert(context.paymentInfo.owner.equals(key(program))&&context.paymentInfo.executable===false&&context.paymentInfo.data.length===100
   &&record?.cycle===String(addresses.cycle)&&record.recipient===recipient&&record.amount===leaf.amount&&record.receivedAmount===leaf.amount
   &&record.leafIndex===leaf.index&&Number.isSafeInteger(record.paidAt)&&record.paidAt>=schedule.payoutAt);
 }else assert(!saved.reserved&&saved.distributedAmount===saved.totalAmount,'Only completed retained cycles may recover reclaimed receipts.');
 let native;
 if(schedule.feePayerMode===X_WALLET_FEE_MODE){
  assert(schedule.kind==='x'&&!bitmap);const attempt=schedule.xWalletAttempts?.payout;
  const hash=attempt?.proof?.programDataSha256||route.programDataSha256
   ||(await readProgramDataEvidence(connection,program,{cluster,rpcUrl:''})).sha256;
  const walletContext=xWalletContext(schedule,{programId:program,authority,programDataSha256:hash});
  const proof=await verifyXWalletReceipt({connection,plan:schedule,context:walletContext,attempt});
  assert(proof?.finalized&&proof.failed===false&&proof.xWalletTransactionVerified&&proof.signature===paidSignature&&proof.amount===leaf.amount);
  native={amountLamports:Number(leaf.amount),actualReceivedLamports:Number(proof.netRecipientCreditLamports),feePayer:proof.feePayer,feeLamports:proof.feeLamports,recipientRentLamports:0};
 }else native=exactNativeTransfer(tx,{program,authority,addresses,manifest,leaf,bitmap,expectedSignature:paidSignature});
 return {signature:paidSignature,source:`automatic-${schedule.kind}`,to:recipient,mint:schedule.mint,...native,
  slot:tx.slot,blockTime:tx.blockTime??null,paymentAccount:payment.payment,cycleId:manifest.cycleId,nativePaymentVerified:true};
}
