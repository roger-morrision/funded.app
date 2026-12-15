// Canonical unsigned construction only. Actual private policy/pricing/quote
// ownership and creator approval must be established by the private adapter.
// This module never signs, burns, broadcasts, stores, or grants admission.
import assert from 'node:assert/strict';
import {PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,unpackMint,unpackAccount,getAssociatedTokenAddressSync,createBurnCheckedInstruction} from '@solana/spl-token';
import {PUMP_SDK} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {validateCustodyLaunchPromotionTerms} from './custody-launch-promotion-policy.mjs';
import {buildLaunchMintRouter} from '../launch-flow.js';
import {launchReserveInstructions,quoteAtomicReserveBuy} from '../launch-community-reserve.js';
import {launchServiceFeeInstructions} from '../launch-service-fee.js';
import {buildFeeDistributionPolicy} from '../distribution-policy.js';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {devnetLaunchMetadataUri} from '../devnet-metadata.js';
import {assertRpcNetwork} from '../solana-network.js';

const units=value=>{assert(typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value)&&BigInt(value)<=0xffffffffffffffffn,'Exact bounded promotion units required.');return BigInt(value);};
function snapshotConstructionData(value){
 let nodes=0;const ancestors=new Set();
 const copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded promotion construction data required.');
  if(v===undefined||v===null||typeof v==='boolean')return v;
  if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  if(typeof v==='string'){assert(v.length<16384);return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain acyclic promotion construction data required.');
  ancestors.add(v);const descriptors=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(descriptors);assert(keys.length<=200);
  let result;if(array){const length=descriptors.length.value;assert(keys.length===length+1);result=Array.from({length},(_,n)=>{const d=descriptors[n];assert(d?.enumerable&&Object.hasOwn(d,'value'),'Promotion construction accessors refused.');return copy(d.value,depth+1);});}
  else result=Object.fromEntries(keys.map(key=>{const d=descriptors[key];assert(typeof key==='string'&&d.enumerable&&Object.hasOwn(d,'value'),'Promotion construction accessors refused.');return[key,copy(d.value,depth+1)];}));
  ancestors.delete(v);return result;
 };return copy(value);
}
export async function buildCustodyPromotionLaunchTransaction({connection,session,mint,input,config,metadata,quote,promotionQuote,policy,pins,nativeQuote,reviewedCost}){
 // Keep native dependencies outside the data snapshot. No caller-owned policy,
 // array or registration fact is read again after the first asynchronous read.
 ({input,config,metadata,quote,promotionQuote,policy,pins,nativeQuote,reviewedCost}=snapshotConstructionData({input,config,metadata,quote,promotionQuote,policy,pins,nativeQuote,reviewedCost}));
 assert(config?.ready===true&&config.paidPromotionLaunch===true&&config.cluster==='devnet','Optional private paid promotion construction is unavailable.');
 assert(input.supply===1000000000&&input.decimals===6&&Number.isInteger(input.communityAllocation)&&input.communityAllocation>=3&&input.communityAllocation<=50
  &&!input.quoteMint&&!input.initialBuySol&&input.developerLockSeconds===undefined&&!input.feeShares.solClaimPercent,'Promotion construction requires its dedicated SOL launch without developer or X allocation.');
 assert(input.promotionTier===promotionQuote.tier,'Paid promotion tier differs from the explicit review.');
 const payer=new PublicKey(String(session.address)),mintKey=new PublicKey(String(mint.publicKey)),p=policy.promotionAgency;
 const agency={version:MARKETING_AGENCY_POLICY.version,configRevision:p.revision,selectedAgents:p.selectedAgents};
 const terms={mint:String(mintKey),creatorWallet:String(payer),cluster:'devnet',feeRouterProgramId:config.programId,feeRouterInitialAuthority:config.initialAuthority,
  protocolSplit:config.protocolSplit,marketingAgency:agency,promotion:{tier:promotionQuote.tier,amountTokens:promotionQuote.amountTokens,fundedMint:policy.fundedMint,quoteId:promotionQuote.id}};
 const facts=validateCustodyLaunchPromotionTerms({terms,policy,pins,quote:promotionQuote,now:Date.now()});
 assert(quote.mint===String(mintKey)&&quote.payer===String(payer)&&quote.policyHash===facts.serviceFeeHash
  &&quote.amountLamports===pins.serviceFees.policy.launchLamports&&quote.amountLamports===reviewedCost.serviceLamports,'The existing SOL launch service quote or reviewed fee changed.');
 assert(Date.parse(quote.expiresAt)>Date.now()+60000&&Date.parse(promotionQuote.expiresAt)>Date.now()+30000,'Promotion or service quote is too close to expiry.');
 assert(metadata.uri===devnetLaunchMetadataUri(String(mintKey),'https://funded.vip'),'Exact private launch metadata URI required.');
 assert(nativeQuote&&Number.isSafeInteger(nativeQuote.slot)&&nativeQuote.slot>0&&nativeQuote.tokenProgram===String(TOKEN_PROGRAM_ID)
  &&Number.isInteger(nativeQuote.tokenDecimals)&&nativeQuote.tokenDecimals>=0&&nativeQuote.tokenDecimals<=18
  &&nativeQuote.lookupAddress===config.reserve.lookupTable,'Exact projected native promotion token and lookup facts required.');
 // Validate the service instruction before native reads. It is constructed once
 // below alongside exactly one independently quoted RICH burn.
 const service=launchServiceFeeInstructions({payer,mint:mintKey,quote});
 await assertRpcNetwork(connection,'devnet');
 const richMint=new PublicKey(policy.fundedMint),ata=getAssociatedTokenAddressSync(richMint,payer);
 const snapshot=await connection.getMultipleAccountsInfoAndContext([richMint,ata],{commitment:'finalized',minContextSlot:nativeQuote.slot});
 assert(Number.isSafeInteger(snapshot?.context?.slot)&&snapshot.context.slot>=nativeQuote.slot&&snapshot.value?.length===2,'Finalized contextual RICH snapshot required.');
 const mintInfo=snapshot.value[0],accountInfo=snapshot.value[1];assert(mintInfo?.executable===false&&accountInfo?.executable===false,'Native RICH custody is unavailable.');
 const rich=unpackMint(richMint,mintInfo,TOKEN_PROGRAM_ID),account=unpackAccount(ata,accountInfo,TOKEN_PROGRAM_ID);
 const amount=BigInt(facts.amountTokens)*10n**BigInt(rich.decimals);
 assert(rich.isInitialized&&rich.decimals===nativeQuote.tokenDecimals&&amount>0n&&amount<=0xffffffffffffffffn
  &&account.isInitialized&&!account.isFrozen&&!account.isNative&&account.mint.equals(richMint)&&account.owner.equals(payer)
  &&account.delegate===null&&account.closeAuthority===null&&account.amount>=amount&&rich.supply>=amount,'Exact native RICH owner, decimals, supply or spendable balance changed.');
 assert(units(nativeQuote.burnBaseUnits)===amount&&units(reviewedCost.promotionBurnBaseUnits)===amount,'Exact reviewed RICH burn base units changed.');
 const burn=createBurnCheckedInstruction(ata,richMint,payer,amount,rich.decimals,[],TOKEN_PROGRAM_ID),reserveTokens=input.communityAllocation*10000000;
 const buy=await quoteAtomicReserveBuy({connection,supply:input.supply,decimals:6,reserveTokens});
 assert(buy.maxSolAmountLamports<=units(reviewedCost.buyMaximum),'The unchanged community reserve exceeds the reviewed maximum.');
 const split=agencyProtocolSplit(p.protocolUnits),router=buildLaunchMintRouter({mint:mintKey,payer,v3FeeRouter:{programId:policy.programId,initialAuthority:policy.authority,split,agency},feeShares:input.feeShares});
 const reserve=launchReserveInstructions({mint:mintKey,payer,programId:policy.programId,authority:policy.authority,reserveTokens,decimals:6});
 const pump=await PUMP_SDK.createV2AndBuyInstructions({global:buy.global,mint:mintKey,name:input.name,symbol:input.symbol,uri:metadata.uri,creator:router.router.address,user:payer,
  amount:new BN(String(reserve.amount)),solAmount:new BN(String(buy.solAmountLamports)),mayhemMode:false,cashback:false,holderReward:false});
 const lookup=await connection.getAddressLookupTable(new PublicKey(nativeQuote.lookupAddress),{commitment:'finalized',minContextSlot:snapshot.context.slot});
 assert(Number.isSafeInteger(lookup?.context?.slot)&&lookup.context.slot>=snapshot.context.slot&&lookup.value?.key.equals(new PublicKey(nativeQuote.lookupAddress))&&lookup.value.isActive(),'Actual active promotion lookup table required.');
 const lifetime=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:lookup.context.slot});
 assert(Number.isSafeInteger(lifetime?.context?.slot)&&lifetime.context.slot>=lookup.context.slot&&Number.isSafeInteger(lifetime.value?.lastValidBlockHeight)&&lifetime.value.lastValidBlockHeight>0,'Actual contextual launch lifetime required.');
 const transaction=new VersionedTransaction(new TransactionMessage({payerKey:payer,recentBlockhash:lifetime.value.blockhash,instructions:[burn,router.instruction,...pump,...reserve.instructions,...service]}).compileToV0Message([lookup.value]));
 let wire;try{wire=transaction.serialize();}catch{throw Error('The complete paid promotion packet cannot fit the 1232-byte limit.');}
 assert(wire.length<=1232&&transaction.message.header.numRequiredSignatures===2
  &&transaction.message.staticAccountKeys[0].equals(payer)&&transaction.message.staticAccountKeys[1].equals(mintKey),'The complete promotion packet cannot fit its reviewed 1232-byte two-owner transaction.');
 assert(Date.parse(quote.expiresAt)>Date.now()+60000&&Date.parse(promotionQuote.expiresAt)>Date.now()+30000,'Quotes expired while constructing the unchanged promotion packet.');
 const registration={chain:'solana',cluster:'devnet',mint:String(mintKey),creatorWallet:String(payer),communityAllocation:input.communityAllocation,metadataUri:metadata.uri,
  feeDistribution:buildFeeDistributionPolicy({...input.feeShares,feeRouterAddress:String(router.router.address)},{fundedSplit:split}),
  pumpFeeRoute:{scope:'per-mint-v3',router:String(router.router.address),programId:policy.programId,initialAuthority:policy.authority,protocolSplit:split},marketingAgency:agency,
  creatorLaunchBurn:{...terms.promotion},launchServiceFee:{quoteId:quote.id,policyHash:quote.policyHash,amountLamports:quote.amountLamports,recipient:quote.recipient}};
 return{transaction,registration,lastValidBlockHeight:lifetime.value.lastValidBlockHeight,buyLamports:String(buy.solAmountLamports),maximumBuyLamports:String(buy.maxSolAmountLamports),
  reserveTokens:String(reserveTokens),reserveVault:String(reserve.vault),burn:{mint:String(richMint),tokenProgram:String(TOKEN_PROGRAM_ID),tokenAccount:String(ata),amountBaseUnits:String(amount),decimals:rich.decimals},
  privateQuoteOwned:false,nativePriceVerified:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};
}
