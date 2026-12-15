// Offline diagnostic only. A self-consistent capture proves neither provenance nor
// freshness. No resident handle, admission, registration, signing or transport here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same,types} from 'node:util';
import {AddressLookupTableAccount,AddressLookupTableProgram,PublicKey,SystemProgram,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,NATIVE_MINT,NATIVE_MINT_2022,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {GLOBAL_PDA,PUMP_PROGRAM_ID,PUMP_FEE_PROGRAM_ID,PUMP_FEE_CONFIG_PDA,QUOTE_CONTROL_PDA,
 FEE_CONFIG_CURRENT_SIZE,PUMP_SDK,getBuySolAmountFromTokenAmount,initialVirtualQuoteReservesFor} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {normalizeLaunchInput} from '../launch-core.js';
import {normalizeDevnetMetadataOrigin,devnetLaunchMetadataUri} from '../devnet-metadata.js';
import {validateCommunityAllocation} from '../airdrop-policy.js';
import {validateFeeDistribution} from '../distribution-policy.js';
import {buildAgencyMintV3InitializeInstruction,deriveAgencyConfigV3} from '../agency-mint-router-v3.js';
import {launchBuyCapacity,launchReserveInstructions} from '../launch-community-reserve.js';
import {launchServiceFeeInstructions,launchServiceMemo} from '../launch-service-fee.js';
import {canonicalGenerationJSON} from './devnet-generation-policy.mjs';
import {verifyStandardAgencyConfig} from './custody-launch-agency.mjs';
import {requirePairedQuoteAccount,requirePairedTokenAccount} from './paired-claim-intent.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=s=>assert(typeof s==='string'&&/^[a-f0-9]{64}$/.test(s),'Canonical capture digest required.');
const positive=n=>Number.isSafeInteger(n)&&n>0;
function exact(o,names){
 assert(o&&typeof o==='object'&&!Array.isArray(o),'Captured object required.');
 assert.deepEqual(Object.keys(o).sort(),names.split(' ').sort(),'Unexpected paired launch fields.');
}
function key(s){
 assert(typeof s==='string'&&s.length>=32&&s.length<=44,'Base58 public key required.');
 const k=new PublicKey(s);
 assert(String(k)===s&&!k.equals(PublicKey.default),'Invalid paired launch key.');
 return k;
}
function units(s){
 assert(typeof s==='string'&&/^[1-9]\d{0,19}$/.test(s)&&BigInt(s)<=0xffffffffffffffffn,'Positive canonical u64 required.');
 return BigInt(s);
}
// No JSON hooks, accessors, aliases into caller storage, or deferred reads. Do
// this before the first SDK await, including nested policy and account bytes.
function snapshot(input){
 let nodes=0,remaining=128*1024;
 function copy(v,depth){
  assert(++nodes<=2048&&depth<=12,'Capture exceeds structural limits.');
  if(typeof v==='string'){
   remaining-=Buffer.byteLength(v);
   assert(remaining>=0&&v.length<=32768,'Capture exceeds byte limits.');
   return v;
  }
  if(v===null||typeof v==='boolean'||Number.isSafeInteger(v))return v;
  assert(typeof v==='object'&&!types.isProxy(v),'Only plain capture data accepted.');
  const list=Array.isArray(v),names=Reflect.ownKeys(v);
  assert(Object.getPrototypeOf(v)===(list?Array.prototype:Object.prototype)&&names.length<=513,'Expected bounded plain capture.');
  if(list)assert(v.length<=512&&names.length===v.length+1,'Dense capture arrays required.');
  const out=list?[]:{};
  for(const name of names){
   if(list&&name==='length')continue;
   assert(typeof name==='string'&&(list?name===String(out.length):/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)),'Invalid capture field.');
   const d=Object.getOwnPropertyDescriptor(v,name);
   assert(d.enumerable&&Object.hasOwn(d,'value'),'Expected plain capture descriptor.');
   out[name]=copy(d.value,depth+1);
  }
  return out;
 }
 return copy(input,0);
}
function account(raw,address,owner){
 exact(raw,'address owner executable dataBase64');
 assert(raw.address===String(address)&&raw.owner===String(owner)&&raw.executable===false,'Paired account identity differs.');
 assert(typeof raw.dataBase64==='string'&&raw.dataBase64.length>0);
 const data=Buffer.from(raw.dataBase64,'base64');
 assert(data.toString('base64')===raw.dataBase64,'Noncanonical account bytes.');
 return {owner:new PublicKey(owner),executable:false,data};
}
function deployment(d,t,n){
 exact(d,'cluster genesisHash generationId generationIdentityDigest programId programDataSha256 authority metadataOrigin lookupTable lookupTableHash lookupAuthority agency serviceRecipient serviceAmountLamports servicePolicyHash');
 exact(t,'name symbol payer mint communityAllocation creatorWalletPercent holderAirdropPercent solClaimPercent quoteMint tokenProgram decimals feeRecipient buybackFeeRecipient quotedQuoteUnits maximumQuoteUnits');
 exact(n,'commitment slot minContextSlot blockHeight lastValidBlockHeight blockhash global fees quoteControl agency mint walletQuote lookupTable');
 assert(d.cluster==='devnet'&&d.genesisHash===SOLANA_GENESIS.devnet,'Only Devnet capture supported.');
 assert(typeof d.generationId==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(d.generationId));
 digest(d.generationIdentityDigest);digest(d.programDataSha256);digest(d.lookupTableHash);digest(d.servicePolicyHash);
 assert(typeof d.metadataOrigin==='string'&&d.metadataOrigin.startsWith('https://')&&normalizeDevnetMetadataOrigin(d.metadataOrigin)===d.metadataOrigin);
 assert(n.commitment==='finalized'&&positive(n.minContextSlot)&&positive(n.slot)&&n.slot>=n.minContextSlot,'Finalized context required.');
 assert(positive(n.blockHeight)&&positive(n.lastValidBlockHeight)&&n.lastValidBlockHeight>n.blockHeight,'Invalid blockhash lifetime.');
 key(n.blockhash);
 const payer=key(t.payer),mint=key(t.mint),authority=key(d.authority),programId=key(d.programId);
 for(const k of [payer,mint,authority])assert(PublicKey.isOnCurve(k.toBytes()),'Expected signing point.');
 const roles=[t.payer,t.mint,d.authority,d.programId,t.quoteMint,d.serviceRecipient,t.feeRecipient,t.buybackFeeRecipient,d.lookupTable];
 assert(new Set(roles).size===roles.length,'Conflicting launch identities.');
 key(d.serviceRecipient);
 const metadata=normalizeLaunchInput({name:t.name,symbol:t.symbol,supply:1_000_000_000,decimals:6});
 assert(metadata.name===t.name&&metadata.symbol===t.symbol&&Buffer.byteLength(t.name)<=32,'Canonical metadata required.');
 assert(Number.isSafeInteger(t.communityAllocation)&&validateCommunityAllocation(t.communityAllocation).valid);
 assert(t.solClaimPercent===0&&Number.isInteger(t.creatorWalletPercent)&&Number.isInteger(t.holderAirdropPercent)&&validateFeeDistribution(t).valid);
 const agency=account(n.agency,deriveAgencyConfigV3(programId).address,programId);
 verifyStandardAgencyConfig(agency,programId,d.agency);
 return {payer,mint,authority,programId};
}

function operatorTable(d,n){
 const address=key(d.lookupTable),owner=key(d.lookupAuthority);
 const {data}=account(n.lookupTable,address,AddressLookupTableProgram.programId);
 assert(sha(data)===d.lookupTableHash&&data.length>56&&data.length<=56+256*32&&(data.length-56)%32===0,'Lookup table bytes differ.');
 const state=AddressLookupTableAccount.deserialize(data),table=new AddressLookupTableAccount({key:address,state});
 assert(table.isActive()&&state.authority?.equals(owner)&&state.lastExtendedSlot<n.slot&&state.lastExtendedSlotStartIndex<state.addresses.length,
  'An active, warmed, operator-bound lookup table is required.');
 assert(new Set(state.addresses.map(String)).size===state.addresses.length,'Duplicate table entry.');
 return table;
}
function serviceFee(d,t,q,historical){
 exact(q,'cluster genesisHash id payer mint policyHash recipient amountLamports createdAt expiresAt');
 assert(q.cluster===d.cluster&&q.genesisHash===d.genesisHash&&q.mint===t.mint&&q.payer===t.payer&&q.policyHash===d.servicePolicyHash
  &&q.recipient===d.serviceRecipient&&q.amountLamports===d.serviceAmountLamports,'Captured service quote differs.');
 assert(typeof q.id==='string'&&/^launch_service_\d{1,20}_[a-f0-9]{16}$/.test(q.id));
 const created=Date.parse(q.createdAt),expires=Date.parse(q.expiresAt);
 assert(created>0&&new Date(created).toISOString()===q.createdAt&&new Date(expires).toISOString()===q.expiresAt
  &&expires-created===600000&&q.id.split('_')[2]===String(created),'Original service quote window required.');
 if(!historical){
  const now=Date.now();
  assert(created<=now&&expires>now+60000,'Current service quote with preparation margin required.');
  return launchServiceFeeInstructions({payer:t.payer,mint:t.mint,quote:q,cluster:d.cluster});
 }
 // Recreate the original service instructions without manufacturing a new
 // expiration date or calling the live-only service authorization helper.
 assert(q.payer!==q.recipient&&typeof q.amountLamports==='string'&&/^(0|[1-9]\d{0,9})$/.test(q.amountLamports)
  &&BigInt(q.amountLamports)<=5_000_000_000n,'Original service fee differs.');
 const lamports=BigInt(q.amountLamports);
 return [
  ...(lamports?[SystemProgram.transfer({fromPubkey:key(q.payer),toPubkey:key(q.recipient),lamports})]:[]),
  new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
   keys:[],data:Buffer.from(launchServiceMemo(t.mint,q.id))}),
 ];
}
function pricing(t,n,payer){
 const quoteMint=key(t.quoteMint),quoteTokenProgram=key(t.tokenProgram);
 assert(![NATIVE_MINT,NATIVE_MINT_2022].some(k=>k.equals(quoteMint))&&[TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(k=>k.equals(quoteTokenProgram)),
  'Only external paired quote assets supported.');
 const mintAccount=account(n.mint,quoteMint,quoteTokenProgram);
 assert(mintAccount.data.length===82&&mintAccount.data[45]===1,'Unsupported quote mint allocation.');
 const mint=requirePairedQuoteAccount(mintAccount,t);
 const ata=getAssociatedTokenAddressSync(quoteMint,payer,false,quoteTokenProgram);
 const walletAccount=account(n.walletQuote,ata,quoteTokenProgram);
 assert(walletAccount.data[108]===1,'Initialized quote account required.');
 const wallet=requirePairedTokenAccount(walletAccount,t,String(ata),t.payer);
 const maximum=units(t.maximumQuoteUnits);
 assert(wallet.amount>=maximum&&mint.supply>=wallet.amount,'Insufficient quote token balance.');
 const raw=account(n.global,GLOBAL_PDA,PUMP_PROGRAM_ID);
 // SDK 4.3.1 decodes the first 1088 bytes. Do not silently price a newer
 // block-zero tax or accept an unknown trailing layout.
 assert([1088,1104].includes(raw.data.length)&&raw.data.subarray(1088).every(b=>b===0),'Unsupported Pump Global extension or block-zero tax.');
 const global=PUMP_SDK.decodeGlobal(raw);
 assert(global.initialized&&global.createV2Enabled&&global.tokenTotalSupply.toString()==='1000000000000000','Unsupported Pump launch supply or mode.');
 const feeRecipient=key(t.feeRecipient),buybackFeeRecipient=key(t.buybackFeeRecipient);
 assert([global.feeRecipient,...global.feeRecipients].some(k=>k.equals(feeRecipient))&&global.buybackFeeRecipients.some(k=>k.equals(buybackFeeRecipient)),
  'Captured Pump fee destination not listed.');
 const fees=account(n.fees,PUMP_FEE_CONFIG_PDA,PUMP_FEE_PROGRAM_ID);
 assert(fees.data.length===FEE_CONFIG_CURRENT_SIZE,'Unsupported fee allocation.');
 const feeConfig=PUMP_SDK.decodeFeeConfig(fees);
 const [,bump]=PublicKey.findProgramAddressSync([Buffer.from('fee_config'),PUMP_PROGRAM_ID.toBuffer()],PUMP_FEE_PROGRAM_ID);
 assert(feeConfig.bump===bump&&feeConfig.feeTiers.length>0,'Invalid Pump fee configuration.');
 const quoteControl=PUMP_SDK.decodeQuoteControl(account(n.quoteControl,QUOTE_CONTROL_PDA,PUMP_PROGRAM_ID));
 const entries=quoteControl.mints.filter(entry=>entry.mint.equals(quoteMint));
 assert(entries.length<=1&&(entries.length===1||global.whitelistedQuoteMints.some(k=>k.equals(quoteMint))),
  'Listed quote required. Pump-coin pricing unsupported.');
 assert(initialVirtualQuoteReservesFor(global,quoteMint,quoteControl).gtn(0),'Positive quote reserve required.');
 const reserveTokens=t.communityAllocation*10_000_000;
 const {reserveBaseUnits}=launchBuyCapacity({global,decimals:6,reserveTokens});
 const amount=new BN(String(reserveBaseUnits));
 assert(global.initialVirtualTokenReserves.gt(amount),'Insufficient curve reserves.');
 const price=getBuySolAmountFromTokenAmount({global,feeConfig,mintSupply:null,bondingCurve:null,amount,quoteMint,quoteControl});
 const quoted=units(t.quotedQuoteUnits);
 assert(price.toString()===t.quotedQuoteUnits,'Captured reserve quote differs from native-format pricing.');
 // Same outer ceiling as quoteAtomicReserveBuy. It never supplies, increases,
 // or approves the caller's cap. An actual issuer must independently own it.
 assert(maximum>=quoted&&maximum<=quoted+(quoted+99n)/100n,'Captured buy limit outside reserve bounds.');
 return {global,quoteMint,quoteTokenProgram,amount,quoteAmount:new BN(t.maximumQuoteUnits),feeRecipient,buybackFeeRecipient,reserveTokens};
}

async function pumpInstructions(d,t,{payer,mint},creator,price){
 const {global,quoteMint,quoteTokenProgram,amount,quoteAmount,feeRecipient,buybackFeeRecipient}=price;
 const common={mint,user:payer,creator,amount,quoteAmount,quoteMint,quoteTokenProgram};
 // With slippage omitted the SDK pads the supplied maximum again. Its helper
 // also randomizes fee accounts. Rebuild the entire buy, including both fee
 // ATAs, with the two snapshot recipients instead of patching account keys.
 const pump=await PUMP_SDK.createV2AndBuyV2Instructions({...common,global,name:t.name,symbol:t.symbol,
  uri:devnetLaunchMetadataUri(t.mint,d.metadataOrigin),mayhemMode:false,cashback:false,holderReward:false,slippage:0});
 const buy=await PUMP_SDK.getBuyV2InstructionRaw({...common,tokenProgram:TOKEN_2022_PROGRAM_ID,feeRecipient,buybackFeeRecipient});
 assert(pump.length===3&&pump[0].keys.length===20&&pump[0].programId.equals(PUMP_PROGRAM_ID)
  &&buy.programId.equals(PUMP_PROGRAM_ID)&&buy.keys.length===27&&buy.data.equals(pump[2].data),'Unexpected SDK instruction layout.');
 assert(buy.data.length===25&&buy.data.readBigUInt64LE(8)===BigInt(amount.toString())
  &&buy.data.readBigUInt64LE(16)===BigInt(t.maximumQuoteUnits)&&buy.data[24]===0,'Unexpected reserve amount, cost cap or partial fill.');
 return [pump[0],pump[1],buy];
}
async function construct(input,historical){
 exact(input,'deployment terms service native');
 const {deployment:d,terms:t,service,native:n}=input;
 const keys=deployment(d,t,n),{payer,mint,programId,authority}=keys;
 const table=operatorTable(d,n),price=pricing(t,n,payer);
 const router=buildAgencyMintV3InitializeInstruction({programId,mint,creator:payer,authority,
  shares:t,selectedAgents:d.agency.selectedAgents,configRevision:d.agency.revision});
 const reserve=launchReserveInstructions({mint,payer,programId,authority,reserveTokens:price.reserveTokens,decimals:6});
 const pump=await pumpInstructions(d,t,keys,router.router.address,price);
 const serviceInstructions=serviceFee(d,t,service,historical);
 const instructions=[router.instruction,...pump,...reserve.instructions,...serviceInstructions];
 const message=new TransactionMessage({payerKey:payer,recentBlockhash:n.blockhash,instructions}).compileToV0Message([table]);
 assert(message.header.numRequiredSignatures===2&&message.staticAccountKeys[0].equals(payer)&&message.staticAccountKeys[1].equals(mint),
  'Expected only payer and mint signatures.');
 assert(message.addressTableLookups.length===1&&message.addressTableLookups[0].accountKey.equals(table.key),'Pinned table required.');
 let serialized;
 try{serialized=message.serialize();}catch(cause){throw new Error('Paired wire exceeds packet limits.',{cause});}
 assert(1+128+serialized.length<=1232,'Paired wire requires '+(129+serialized.length)+' bytes, exceeding the 1232 byte packet limit. Splitting is unavailable.');
 const wire=Buffer.from(new VersionedTransaction(message).serialize());
 return Object.freeze({kind:'paired-reserve-wire-v1',generationId:d.generationId,generationIdentityDigest:d.generationIdentityDigest,
  captureHash:sha(JSON.stringify(input)),payer:t.payer,
  mint:t.mint,router:String(router.router.address),quoteMint:t.quoteMint,tokenProgram:t.tokenProgram,decimals:t.decimals,
  reserveBaseUnits:String(reserve.amount),quotedQuoteUnits:t.quotedQuoteUnits,maximumQuoteUnits:t.maximumQuoteUnits,
  serviceFeeLamports:service.amountLamports,lookupTable:d.lookupTable,blockhash:n.blockhash,lastValidBlockHeight:n.lastValidBlockHeight,
  unsignedTransactionBase64:wire.toString('base64'),messageHash:sha(serialized),packetBytes:wire.length,
  financialAdmission:false,signingAllowed:false,transportAllowed:false,sourceAdmission:false});
}

export async function buildUnsignedPairedLaunch(capture){
 return construct(snapshot(capture),false);
}

// Only the issuer's canonical capture order survives jsonb. Reconstruction
// checks historical consistency, never the current bank or eligibility to sign.
export async function verifyRetainedPairedLaunchWire(value){
 const saved=snapshot(value);
 exact(saved,'capture wire');
 const canonical=JSON.parse(canonicalGenerationJSON(saved.capture));
 const reconstructed=await construct(canonical,true);
 assert(same(reconstructed,saved.wire),'Retained paired wire differs from the original paired reconstruction.');
 return Object.freeze({financialAdmission:false,signingAllowed:false,transportAllowed:false,sourceAdmission:false});
}
