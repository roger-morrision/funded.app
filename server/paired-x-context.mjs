// Typed pure context. JSON validation grants neither source admission nor signing.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync} from '@solana/spl-token';
import {buildRewardManifest} from '../reward-merkle.js';
import {plannedRewardPayoutAt} from '../protocol-guard.js';
import {pairedClaimDigest,pairedClaimExact,requirePairedClaimIntent} from './paired-claim-intent.mjs';
import {requireVerifiedPairedXFunding} from './paired-claim-native-proof.mjs';

const key=v=>new PublicKey(v),pda=(i,...s)=>String(PublicKey.findProgramAddressSync(s,key(i.programId))[0]);
const fields=['version','flow','kind','feePayerMode','generationId','intentHash','mint','quoteMint','tokenProgram','decimals','wallet','xUserId','authority','fundingSignature','fundingMessageHash','fundingWireHash','fundingProofHash','fundingSlot','fundingBlockTime','cycleId','root','amountUnits','cutoffAt','payoutAt','timingPolicy','addresses'];
function derive(intent,funding){
 const {intentHash}=requirePairedClaimIntent(intent);assert(intent.kind==='x'&&intent.cluster==='devnet','Dedicated paired X requires Devnet X intent.');
 const cycleId=pairedClaimDigest({domain:'funded-paired-x-cycle-v1',generationId:intent.generationId,intentHash,fundingSignature:funding.signature});
 const manifest=buildRewardManifest({cycleId,asset:intent.quoteMint,allocations:[{recipient:intent.wallet,amount:intent.amountUnits}]});
 assert(Number.isSafeInteger(funding.transactionSlot)&&funding.transactionSlot>=intent.contextSlot&&Number.isSafeInteger(funding.blockTime)&&funding.blockTime>0);
 const vault=intent.addresses.rewardVault,cycle=pda(intent,Buffer.from('reward-cycle-v1'),key(vault).toBuffer(),Buffer.from(cycleId,'hex'));
 const context={version:1,flow:'paired-x-token-v1',kind:'x',feePayerMode:'wallet-funding-authority-downstream-v1',generationId:intent.generationId,intentHash,
  mint:intent.mint,quoteMint:intent.quoteMint,tokenProgram:intent.tokenProgram,decimals:intent.decimals,wallet:intent.wallet,xUserId:intent.xUserId,authority:intent.authority,
  fundingSignature:funding.signature,fundingMessageHash:funding.messageHash,fundingWireHash:funding.wireHash,fundingProofHash:funding.proofHash,
  fundingSlot:funding.transactionSlot,fundingBlockTime:funding.blockTime,cycleId,root:manifest.root,amountUnits:intent.amountUnits,
  cutoffAt:funding.blockTime,payoutAt:plannedRewardPayoutAt('devnet',funding.blockTime),timingPolicy:'devnet-planned-reward-payout-at-v1',
  addresses:{vault,vaultToken:intent.addresses.recipientToken,reserve:pda(intent,Buffer.from('reward-reserve-v1'),key(vault).toBuffer(),key(intent.quoteMint).toBuffer()),cycle,
   payment:pda(intent,Buffer.from('reward-payment-v1'),key(cycle).toBuffer(),key(intent.wallet).toBuffer()),destination:String(getAssociatedTokenAddressSync(key(intent.quoteMint),key(intent.wallet),false,key(intent.tokenProgram)))}};
 const plan={version:1,flow:context.flow,kind:'x',mint:intent.mint,wallet:intent.wallet,xUserId:intent.xUserId,feePayerMode:context.feePayerMode,manifest,
  fundingProofHash:funding.proofHash,fundingSignature:funding.signature,fundingSlot:funding.transactionSlot,context,contextHash:pairedClaimDigest(context),
  cluster:'devnet',genesisHash:intent.genesisHash,asset:intent.quoteMint,cycle,originalAuthority:intent.authority,cutoffAt:context.cutoffAt,payoutAt:context.payoutAt};
 return{context,contextHash:pairedClaimDigest(context),plan};
}
export function buildPairedXContext({intent,fundingProof}){return derive(intent,requireVerifiedPairedXFunding(fundingProof,intent));}
export function requirePairedXContext(context,{intent,fundingProof}={}){
 pairedClaimExact(context,fields);pairedClaimExact(context.addresses,['vault','vaultToken','reserve','cycle','payment','destination']);
 for(const f of ['fundingMessageHash','fundingWireHash','fundingProofHash'])assert(/^[a-f0-9]{64}$/.test(context[f]));
 assert(typeof context.fundingSignature==='string'&&context.fundingSignature.length>=80&&context.fundingSignature.length<=88);
 const funding=fundingProof?requireVerifiedPairedXFunding(fundingProof,intent):{signature:context.fundingSignature,messageHash:context.fundingMessageHash,wireHash:context.fundingWireHash,proofHash:context.fundingProofHash,transactionSlot:context.fundingSlot,blockTime:context.fundingBlockTime};
 const result=derive(intent,funding);assert.deepEqual(context,result.context,'Immutable paired X native context differs.');return{contextHash:result.contextHash,plan:result.plan};
}
