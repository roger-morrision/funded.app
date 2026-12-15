import assert from 'node:assert/strict';
import {Keypair,PublicKey,AddressLookupTableAccount} from '@solana/web3.js';
import {MintLayout,AccountLayout,TOKEN_PROGRAM_ID,NATIVE_MINT,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_SDK,OnlinePumpSdk,pumpIdl,bondingCurvePda} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {newLaunchAgencySelection,MARKETING_AGENCY_POLICY} from '../../config/marketing-agency.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
import {agencyProtocolUnits,agencyProtocolSplit} from '../../agency-mint-router-v3.js';
import {DEFAULT_SERVICE_FEES,validateServiceFees} from '../../service-fees.js';
import {serviceFeeSnapshot} from '../../server/service-fees.mjs';
import {launchTierAmounts} from '../../launch-tier-quote.js';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {buildLaunchMintRouter} from '../../launch-flow.js';
import {launchReserveInstructions} from '../../launch-community-reserve.js';
import {devnetLaunchMetadataUri} from '../../devnet-metadata.js';
import {W4_PUMP_BUYBACK_RECIPIENTS} from './w4-pump-buyback-recipients.mjs';

// Actual SDK and SPL codecs, synthetic finalized accounts/lookup only. Nothing
// here establishes a private quote, native launch acceptance or a funded tier.
export function custodyPromotionBuildFixture(t,{launchLamports=DEFAULT_SERVICE_FEES.launchLamports,serviceRecipient='distinct'}={}){
 assert(['distinct','payer','authority','pump-fee-recipient'].includes(serviceRecipient),'Fixed data-only fixture service recipient required.');
 const servicePolicy=validateServiceFees({...DEFAULT_SERVICE_FEES,launchLamports});
 const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),key=n=>String(pair(n).publicKey),now=Date.now();
 const payer=pair(16),mint=pair(17),fundedMint=pair(13).publicKey,richAta=getAssociatedTokenAddressSync(fundedMint,payer.publicKey);
 const pins={generationId:'promotion-build-fixture',generationIdentityDigest:'a'.repeat(64),genesisHash:SOLANA_GENESIS.devnet,
  programId:key(11),programDataSha256:'b'.repeat(64),authority:key(12),baseLaunchServicePolicySha256:'c'.repeat(64),
  fundedMint:String(fundedMint),configuredPool:key(14),richAssetsRevision:'9',promotionPolicySha256:'d'.repeat(64),
  serviceFees:{policy:{...servicePolicy},revision:7},agency:{revision:'12',promotionRecipient:key(15),protocolUnits:agencyProtocolUnits(),rules:structuredClone(DEFAULT_AGENCY_RULES)}};
 const policy={version:1,kind:'paid-v3-launch-promotion',cluster:'devnet',genesisHash:pins.genesisHash,
  ...Object.fromEntries(['generationId','generationIdentityDigest','programId','programDataSha256','authority','baseLaunchServicePolicySha256','fundedMint','configuredPool','richAssetsRevision'].map(k=>[k,pins[k]])),
  allowedTiers:['pro','premier'],promotionAgency:{...structuredClone(pins.agency),selectedAgents:newLaunchAgencySelection({promotion:true})}};
 const fee=serviceFeeSnapshot({adminSettings:{serviceFees:pins.serviceFees}}),amountTokens=launchTierAmounts(0.3,pins.serviceFees.policy).pro;
 const promotionQuote={version:1,kind:'paid-v3-launch-promotion-quote',id:`launch_tier_${now}_0123456789abcdef`,cluster:'devnet',genesisHash:pins.genesisHash,
  tier:'pro',payer:String(payer.publicKey),mint:String(mint.publicKey),fundedMint:String(fundedMint),richAssetsRevision:pins.richAssetsRevision,configuredPool:pins.configuredPool,
  market:'pump-curve',pool:null,bondingCurve:String(bondingCurvePda(fundedMint)),amountTokens,usd:pins.serviceFees.policy.proUsd,tokenPriceUsd:0.3,
  serviceFeeHash:fee.hash,promotionPolicySha256:pins.promotionPolicySha256,createdAt:new Date(now-1000).toISOString(),expiresAt:new Date(now-1000+600000).toISOString()};
 const recipient=serviceRecipient==='payer'?String(payer.publicKey):serviceRecipient==='authority'?pins.authority:serviceRecipient==='pump-fee-recipient'?key(80):key(18);
 const quote={id:`launch_service_${now}_abcdef0123456789`,cluster:'devnet',genesisHash:pins.genesisHash,payer:String(payer.publicKey),mint:String(mint.publicKey),recipient,amountLamports:pins.serviceFees.policy.launchLamports,policyHash:fee.hash,createdAt:promotionQuote.createdAt,expiresAt:promotionQuote.expiresAt};
 const config={ready:true,paidPromotionLaunch:true,cluster:'devnet',programId:pins.programId,initialAuthority:pins.authority,protocolSplit:agencyProtocolSplit(),reserve:{lookupTable:key(19)}};
 const input={name:'Promotion',symbol:'PROMO',supply:1000000000,decimals:6,communityAllocation:3,promotionTier:'pro',initialBuySol:0,feeShares:{creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0}};
 const mintData=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mintData);
 const ataData=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint:fundedMint,owner:payer.publicKey,amount:1000000000000n,delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},ataData);
 const accounts=[{owner:TOKEN_PROGRAM_ID,executable:false,lamports:2000000,data:mintData},{owner:TOKEN_PROGRAM_ID,executable:false,lamports:2000000,data:ataData}];
 const global={},feeRecipient=pair(80).publicKey,camel=s=>s.replace(/_([a-z])/g,(_,x)=>x.toUpperCase());
 const zero=type=>typeof type==='object'?Array.from({length:type.array[1]},()=>zero(type.array[0])):type==='pubkey'?feeRecipient:type==='bool'?false:type==='u8'?0:new BN(0);
 for(const field of pumpIdl.types.find(row=>row.name==='Global').type.fields)global[camel(field.name)]=zero(field.type);
 Object.assign(global,{initialized:true,tokenTotalSupply:new BN('1000000000000000'),initialVirtualTokenReserves:new BN('1073000000000000'),initialVirtualSolReserves:new BN('30000000000'),initialVirtualQuoteReserves:new BN('30000000000'),initialRealTokenReserves:new BN('793100000000000'),feeBasisPoints:new BN(100),creatorFeeBasisPoints:new BN(50),feeRecipient,feeRecipients:Array(7).fill(feeRecipient),reservedFeeRecipient:feeRecipient,reservedFeeRecipients:Array(7).fill(feeRecipient),buybackFeeRecipients:W4_PUMP_BUYBACK_RECIPIENTS.map(value=>new PublicKey(value)),createV2Enabled:true});
 const state={pump:[],table:null,emptyLookup:false,richReads:0,pumpBuilds:0,sends:0};
 t.mock.method(OnlinePumpSdk.prototype,'fetchGlobal',async()=>global);
 const create=PUMP_SDK.createV2AndBuyInstructions.bind(PUMP_SDK);
 t.mock.method(PUMP_SDK,'createV2AndBuyInstructions',async(...args)=>{state.pumpBuilds++;state.pump=await create(...args);return state.pump;});
 const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getMultipleAccountsInfoAndContext:async(addresses,options)=>{
  state.richReads++;if(String(addresses[0])!==String(fundedMint)||String(addresses[1])!==String(richAta)||options.commitment!=='finalized')throw Error('Unexpected native RICH snapshot.');return{context:{slot:1000},value:accounts};},
  getAddressLookupTable:async address=>{
   const agency={version:MARKETING_AGENCY_POLICY.version,configRevision:pins.agency.revision,selectedAgents:newLaunchAgencySelection({promotion:true})};
   const router=buildLaunchMintRouter({mint:mint.publicKey,payer:payer.publicKey,v3FeeRouter:{programId:config.programId,initialAuthority:config.initialAuthority,split:config.protocolSplit,agency},feeShares:input.feeShares});
   const reserve=launchReserveInstructions({mint:mint.publicKey,payer:payer.publicKey,programId:config.programId,authority:config.initialAuthority,reserveTokens:30000000,decimals:6});
   const addresses=[...new Set([...state.pump,router.instruction,...reserve.instructions].flatMap(ix=>[String(ix.programId),...ix.keys.map(k=>String(k.pubkey))]).concat([String(fundedMint),String(richAta),quote.recipient,String(TOKEN_PROGRAM_ID),...W4_PUMP_BUYBACK_RECIPIENTS]))].filter(k=>k!==String(payer.publicKey)&&k!==String(mint.publicKey)).map(k=>new PublicKey(k));
   state.table=new AddressLookupTableAccount({key:new PublicKey(config.reserve.lookupTable),state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:state.emptyLookup?[]:addresses}});
   return{context:{slot:1000},value:String(address)===config.reserve.lookupTable?state.table:null};},
  getLatestBlockhashAndContext:async()=>({context:{slot:1000},value:{blockhash:key(20),lastValidBlockHeight:2000}}),
  sendRawTransaction:async()=>{state.sends++;throw Error('No transport in unsigned construction.');}};
 const burnBaseUnits=String(BigInt(amountTokens)*1000000n),nativeQuote={slot:1000,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:6,burnBaseUnits,lookupAddress:config.reserve.lookupTable};
 const options={connection,session:{address:String(payer.publicKey)},mint,input,config,metadata:{uri:devnetLaunchMetadataUri(String(mint.publicKey),'https://funded.vip')},quote,promotionQuote,policy,pins,nativeQuote,reviewedCost:{buyMaximum:'2000000000',promotionBurnBaseUnits:burnBaseUnits,serviceLamports:quote.amountLamports}};
 return{options,payer,mint,fundedMint,richAta,state,accounts,policy,pins};
}
