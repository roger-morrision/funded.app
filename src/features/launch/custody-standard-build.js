import {PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {PUMP_SDK} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {buildLaunchMintRouter} from '../../../launch-flow.js';
import {launchReserveInstructions,quoteAtomicReserveBuy} from '../../../launch-community-reserve.js';
import {launchServiceFeeInstructions} from '../../../launch-service-fee.js';
import {buildFeeDistributionPolicy} from '../../../distribution-policy.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../../config/marketing-agency.js';
import {assertRpcNetwork} from '../../../solana-network.js';

const requireValue=(value,message)=>{if(!value)throw Error(message);};
export async function buildCustodyStandardTransaction({connection,session,mint,input,config,metadata,quote,reviewedCost}){
 requireValue(config.ready===true&&config.standardLaunch===true&&config.cluster==='devnet','Private Standard launch is unavailable.');
 requireValue(input.supply===1000000000&&input.decimals===6&&Number.isInteger(input.communityAllocation)
  &&input.communityAllocation>=3&&input.communityAllocation<=50&&!input.quoteMint&&!input.initialBuySol
  &&!input.feeShares.solClaimPercent,'This private launch supports Standard SOL launches without a developer buy or X allocation.');
 const selected=newLaunchAgencySelection();
 requireValue(config.agency?.version===MARKETING_AGENCY_POLICY.version
  &&JSON.stringify(config.agency.selectedAgents)===JSON.stringify(selected),'Required Standard agents changed. Refresh the launch review.');
 await assertRpcNetwork(connection,'devnet');
 const payer=new PublicKey(session.address),reserveTokens=input.communityAllocation*10000000;
 const buy=await quoteAtomicReserveBuy({connection,supply:input.supply,decimals:6,reserveTokens});
 requireValue(buy.maxSolAmountLamports<=BigInt(reviewedCost.buyMaximum),'The reserve purchase exceeds the reviewed maximum. Refresh the launch estimate.');
 const router=buildLaunchMintRouter({mint:mint.publicKey,payer,v3FeeRouter:{programId:config.programId,initialAuthority:config.initialAuthority,split:config.protocolSplit,agency:config.agency},feeShares:input.feeShares});
 const reserve=launchReserveInstructions({mint:mint.publicKey,payer,programId:config.programId,authority:config.initialAuthority,reserveTokens,decimals:6});
 const pump=await PUMP_SDK.createV2AndBuyInstructions({global:buy.global,mint:mint.publicKey,name:input.name,symbol:input.symbol,uri:metadata.uri,creator:router.router.address,user:payer,amount:new BN(String(reserve.amount)),solAmount:new BN(String(buy.solAmountLamports)),mayhemMode:false,cashback:false,holderReward:false});
 const table=(await connection.getAddressLookupTable(new PublicKey(config.reserve.lookupTable),{commitment:'finalized'})).value;
 requireValue(table?.isActive(),'The launch lookup table is unavailable. No transaction was signed.');
 const lifetime=await connection.getLatestBlockhash('finalized');
 requireValue(Number.isSafeInteger(lifetime.lastValidBlockHeight)&&lifetime.lastValidBlockHeight>0,'A current launch lifetime is required.');
 const transaction=new VersionedTransaction(new TransactionMessage({payerKey:payer,recentBlockhash:lifetime.blockhash,instructions:[router.instruction,...pump,...reserve.instructions,...launchServiceFeeInstructions({payer,mint:mint.publicKey,quote})]}).compileToV0Message([table]));
 requireValue(transaction.serialize().length<=1232&&transaction.message.header.numRequiredSignatures===2
  &&String(transaction.message.staticAccountKeys[0])===session.address&&String(transaction.message.staticAccountKeys[1])===String(mint.publicKey),'The fixed launch does not fit its reviewed two-wallet transaction.');
 const registration={chain:'solana',cluster:'devnet',mint:String(mint.publicKey),creatorWallet:session.address,communityAllocation:input.communityAllocation,metadataUri:metadata.uri,
  feeDistribution:buildFeeDistributionPolicy({...input.feeShares,feeRouterAddress:String(router.router.address)},{fundedSplit:config.protocolSplit}),
  pumpFeeRoute:{scope:'per-mint-v3',router:String(router.router.address),programId:config.programId,initialAuthority:config.initialAuthority,protocolSplit:config.protocolSplit},
  marketingAgency:config.agency,launchServiceFee:{quoteId:quote.id,policyHash:quote.policyHash,amountLamports:quote.amountLamports,recipient:quote.recipient}};
 return {transaction,registration,lastValidBlockHeight:lifetime.lastValidBlockHeight,buyLamports:String(buy.solAmountLamports),maximumBuyLamports:String(buy.maxSolAmountLamports),reserveTokens:String(reserveTokens),reserveVault:String(reserve.vault)};
}
