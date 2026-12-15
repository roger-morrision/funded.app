// Synthetic account bytes for offline construction. Public points only, no key material.
import {createHash} from 'node:crypto';
import {AddressLookupTableProgram,PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,getBuySolAmountFromTokenAmount,
 PUMP_FEE_PROGRAM_ID,PUMP_FEE_CONFIG_PDA,QUOTE_CONTROL_PDA,FEE_CONFIG_CURRENT_SIZE,bondingCurvePda} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import {agencyDiscriminator,agencyProtocolUnits,deriveAgencyConfigV3,buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {launchReserveAddresses} from '../../launch-community-reserve.js';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {devnetLaunchMetadataUri} from '../../devnet-metadata.js';

export const sha=data=>createHash('sha256').update(data).digest('hex');
export function point(label){
 for(let i=0;;i++){
  const bytes=Buffer.from(sha(label+':'+i),'hex');
  if(PublicKey.isOnCurve(bytes))return new PublicKey(bytes);
 }
}
function account(address,owner,data){
 return {address:String(address),owner:String(owner),executable:false,dataBase64:data.toString('base64')};
}
function encode(name,fields,length){
 const {layout,discriminator}=PUMP_SDK.offlinePumpProgram.coder.accounts.accountLayouts.get(name);
 const data=Buffer.alloc(8192);
 Buffer.from(discriminator).copy(data);
 const size=8+layout.encode(fields,data,8);
 if(length&&size>length)throw Error('Account exceeds fixture allocation: '+size);
 return data.subarray(0,length||size);
}
function pumpAccounts(quoteMint,listed,globalBytes){
 const fee=point('fee'),buyback=point('buyback'),global={};
 const zero=t=>typeof t==='object'?Array.from({length:t.array[1]},()=>zero(t.array[0]))
  :t==='pubkey'?fee:t==='bool'?false:t==='u8'?0:new BN(0);
 for(const field of pumpIdl.types.find(t=>t.name==='Global').type.fields)
  global[field.name.replace(/_([a-z])/g,(_,x)=>x.toUpperCase())]=zero(field.type);
 Object.assign(global,{initialized:true,createV2Enabled:true,tokenTotalSupply:new BN('1000000000000000'),
  initialVirtualTokenReserves:new BN('1073000000000000'),initialVirtualSolReserves:new BN('30000000000'),
  initialVirtualQuoteReserves:new BN('30000000000'),initialRealTokenReserves:new BN('793100000000000'),
  feeBasisPoints:new BN(100),creatorFeeBasisPoints:new BN(50),feeRecipient:fee,
  buybackFeeRecipients:Array.from({length:8},(_,i)=>i?point('buyback'+i):buyback)});
 global.whitelistedQuoteMints.fill(PublicKey.default);
 if(listed==='global')global.whitelistedQuoteMints[0]=quoteMint;
 const quoteControl={admin:fee,reservesAdmin:fee,reserved:Array(32).fill(0),
  mints:listed==='control'?[{mint:quoteMint,initialVirtualQuoteReserves:new BN('25000000000')}]:[]};
 const flatFees={lpFeeBps:new BN(0),protocolFeeBps:new BN(90),creatorFeeBps:new BN(25)};
 const [,bump]=PublicKey.findProgramAddressSync([Buffer.from('fee_config'),PUMP_PROGRAM_ID.toBuffer()],PUMP_FEE_PROGRAM_ID);
 const feeConfig={bump,admin:fee,flatFees,feeTiers:[{marketCapLamportsThreshold:new BN(0),fees:flatFees}],
  stableFeeTiers:[],exoticFlatFees:flatFees};
 return {global,fee,buyback,feeConfig,quoteControl,accounts:{
  global:account(GLOBAL_PDA,PUMP_PROGRAM_ID,encode('global',global,globalBytes)),
  fees:account(PUMP_FEE_CONFIG_PDA,PUMP_FEE_PROGRAM_ID,encode('feeConfig',feeConfig,FEE_CONFIG_CURRENT_SIZE)),
  quoteControl:account(QUOTE_CONTROL_PDA,PUMP_PROGRAM_ID,encode('quoteControl',quoteControl))}};
}
function agencyAccount(programId,pin){
 const {address,bump}=deriveAgencyConfigV3(programId),data=Buffer.alloc(117);
 agencyDiscriminator('AgencyConfigV3').copy(data);
 pin.protocolUnits.forEach((n,i)=>data.writeUInt32LE(n,8+4*i));
 new PublicKey(pin.promotionRecipient).toBuffer().copy(data,36);
 data.writeBigUInt64LE(BigInt(pin.revision),68);
 data[76]=bump;
 encodeAgencyRules(pin.rules).copy(data,77);
 return account(address,programId,data);
}
export function setTable(capture,addresses){
 const d=capture.deployment,header=Buffer.alloc(56);
 header.writeUInt32LE(1);
 header.writeBigUInt64LE((1n<<64n)-1n,4);
 header.writeBigUInt64LE(100n,12);
 header[21]=1;
 new PublicKey(d.lookupAuthority).toBuffer().copy(header,22);
 const bytes=Buffer.concat([header,...addresses.map(a=>new PublicKey(a).toBuffer())]);
 d.lookupTableHash=sha(bytes);
 capture.native.lookupTable=account(d.lookupTable,AddressLookupTableProgram.programId,bytes);
}
export async function pairedLaunchFixture({token2022=false,listed='control',allocation=3,globalBytes=1104}={}){
 const payer=point('creator'),mint=point('mint'),programId=point('program'),authority=point('authority');
 const quoteMint=point('quote'),tokenProgram=token2022?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID;
 const {global,feeConfig,quoteControl,fee,buyback,accounts}=pumpAccounts(quoteMint,listed,globalBytes);
 const amount=new BN(String(allocation*10_000_000)).mul(new BN(1_000_000));
 const price=getBuySolAmountFromTokenAmount({global,feeConfig,mintSupply:null,bondingCurve:null,amount,quoteMint,quoteControl});
 const maximum=price.addn(7);
 const agency={revision:'42',promotionRecipient:String(point('promotion')),protocolUnits:agencyProtocolUnits(),
  selectedAgents:newLaunchAgencySelection(),rules:structuredClone(DEFAULT_AGENCY_RULES)};
 const deployment={cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,generationId:'paired-devnet',generationIdentityDigest:sha('generation'),
  programId:String(programId),authority:String(authority),programDataSha256:sha('program'),metadataOrigin:'https://funded.vip',
  lookupTable:String(point('table')),lookupAuthority:String(point('table-authority')),agency,
  serviceRecipient:String(point('treasury')),serviceAmountLamports:'1000000',servicePolicyHash:sha('policy')};
 const now=Date.now(),service={payer:String(payer),mint:String(mint),recipient:deployment.serviceRecipient,
  policyHash:deployment.servicePolicyHash,amountLamports:deployment.serviceAmountLamports,cluster:'devnet',
  genesisHash:SOLANA_GENESIS.devnet,id:'launch_service_'+now+'_0123456789abcdef',
  createdAt:new Date(now).toISOString(),expiresAt:new Date(now+600000).toISOString()};
 const terms={name:'Paired',symbol:'PAIR',payer:String(payer),mint:String(mint),communityAllocation:allocation,
  creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0,
  quoteMint:String(quoteMint),tokenProgram:String(tokenProgram),decimals:6,
  feeRecipient:String(fee),buybackFeeRecipient:String(buyback),quotedQuoteUnits:price.toString(),maximumQuoteUnits:maximum.toString()};
 const mintData=Buffer.alloc(82),ataData=Buffer.alloc(token2022?170:165);
 mintData.writeBigUInt64LE(1_000_000_000_000_000n,36);mintData[44]=6;mintData[45]=1;
 quoteMint.toBuffer().copy(ataData);payer.toBuffer().copy(ataData,32);
 ataData.writeBigUInt64LE(BigInt(maximum.toString()),64);ataData[108]=1;
 if(token2022){ataData[165]=2;ataData.writeUInt16LE(7,166);}
 const walletQuote=getAssociatedTokenAddressSync(quoteMint,payer,false,tokenProgram);
 const native={...accounts,commitment:'finalized',slot:110,minContextSlot:109,blockHeight:200,lastValidBlockHeight:325,
  blockhash:String(point('blockhash')),agency:agencyAccount(programId,agency),
  mint:account(quoteMint,tokenProgram,mintData),walletQuote:account(walletQuote,tokenProgram,ataData)};
 const capture={deployment,terms,native,service};
 async function example(user,base){
  const router=buildAgencyMintV3InitializeInstruction({programId,mint:base,creator:user,authority,
   shares:terms,selectedAgents:agency.selectedAgents,configRevision:agency.revision});
  const args={user,mint:base,creator:router.router.address,quoteMint,quoteTokenProgram:tokenProgram,amount,quoteAmount:maximum,
   name:terms.name,symbol:terms.symbol,uri:devnetLaunchMetadataUri(String(base),deployment.metadataOrigin),
   global,mayhemMode:false,holderReward:false,feeRecipient:fee,buybackFeeRecipient:buyback};
  const create=await PUMP_SDK.createV2Instruction(args),buy=await PUMP_SDK.getBuyV2InstructionRaw(args);
  return {args,router,keys:new Set([router.instruction,create,buy].flatMap(ix=>ix.keys.map(k=>String(k.pubkey))))};
 }
 // Only static addresses common to distinct mints and payers enter this synthetic table.
 const first=await example(payer,mint),other=await example(point('other-payer'),point('other-mint'));
 const staticAddresses=[...first.keys].filter(k=>other.keys.has(k)).concat(deployment.serviceRecipient);
 // The shared table alone fails the packet bound. These four extra launch-specific
 // addresses are synthetic too. No real table provisioning or authority assumed.
 const {vault,destination}=launchReserveAddresses({payer,mint,programId,authority});
 const addresses=staticAddresses.concat([first.router.router.address,bondingCurvePda(mint),vault,destination].map(String));
 setTable(capture,addresses);
 return {capture,staticAddresses,addresses,...first};
}
