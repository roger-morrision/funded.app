// Actual private preparation and fee producer; synthetic native accounts/keys only.
import {Keypair,PublicKey,TransactionMessage,VersionedTransaction,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,getBuySolAmountFromTokenAmount} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {devnetCustodyFixture} from './devnet-isolation-fixture.mjs';
import {launchPreparationRequest} from './devnet-generation-launch-event.mjs';
import {createLaunchServiceQuoteProducer} from '../../server/custody-launch-service-quote.mjs';
import {buildProtectedMintRouterV3InitializeInstruction} from '../../mint-router-v3.js';
import {buildFeeDistributionPolicy} from '../../distribution-policy.js';
import {PROTOCOL_FEE_SPLIT} from '../../config/protocol-fee-split.js';
import {launchReserveInstructions} from '../../launch-community-reserve.js';
import {launchServiceFeeInstructions} from '../../launch-service-fee.js';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {reserveLaunchSymbol} from '../../server/launch-protections.mjs';
import {devnetLaunchMetadataUri,DEVNET_METADATA_ORIGIN} from '../../devnet-metadata.js';
import {agencyDiscriminator,agencyProtocolSplit,agencyProtocolUnits,deriveAgencyConfigV3,buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {newLaunchAgencySelection,MARKETING_AGENCY_POLICY} from '../../config/marketing-agency.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
export async function custodyLaunchBootstrapFixture(t,{agency=false,community=false,developerEscrow=false,autoSettlement=false,residentReferences={},residentFinancialReferences={},selectedAppReferences={},walletIdentityReferences={}}={}){
 const standardAgency=agency?{revision:'42',promotionRecipient:String(Keypair.fromSeed(new Uint8Array(32).fill(84)).publicKey),protocolUnits:agencyProtocolUnits(),selectedAgents:newLaunchAgencySelection(),rules:DEFAULT_AGENCY_RULES}:null;
 const f=await devnetCustodyFixture(t,{launchServicePolicy:true,standardAgency,community,developerEscrow,autoSettlement,residentReferences,residentFinancialReferences,selectedAppReferences,walletIdentityReferences});f.store=f.writerStore;
 const input=await launchPreparationRequest(f),prepared=await f.generation.prepareLaunch(input.request);
 await f.store.writeMetadata({...input.record,metadataOrigin:DEVNET_METADATA_ORIGIN},null,null);
 if(agency)await reserveLaunchSymbol({store:f.store,record:input.record,mintExists:async mint=>f.accounts.has(mint)});
 const quoteProducer=createLaunchServiceQuoteProducer({custodyResident:f.custodyOwner}),quote=await quoteProducer.issue({mint:input.record.mint,payer:input.record.creatorWallet});t.after(async()=>{quoteProducer.stop();await quoteProducer.drain();});
 const fee=Keypair.fromSeed(new Uint8Array(32).fill(81)).publicKey,buyback=new PublicKey('5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD'),global={};
 const camel=s=>s.replace(/_([a-z])/g,(_,x)=>x.toUpperCase());
 const zero=type=>typeof type==='object'?Array.from({length:type.array[1]},()=>zero(type.array[0])):type==='pubkey'?fee:type==='bool'?false:type==='u8'?0:new BN(0);
 for(const field of pumpIdl.types.find(t=>t.name==='Global').type.fields)global[camel(field.name)]=zero(field.type);
 Object.assign(global,{initialized:true,tokenTotalSupply:new BN('1000000000000000'),initialVirtualTokenReserves:new BN('1073000000000000'),initialVirtualSolReserves:new BN('30000000000'),initialVirtualQuoteReserves:new BN('30000000000'),initialRealTokenReserves:new BN('793100000000000'),feeBasisPoints:new BN(100),creatorFeeBasisPoints:new BN(50),feeRecipient:fee,feeRecipients:Array(7).fill(fee),reservedFeeRecipient:fee,reservedFeeRecipients:Array(7).fill(fee),buybackFeeRecipients:[buyback,...Array(7).fill(PublicKey.default)],createV2Enabled:true});
 // Native SOL buys choose one of the eight public Pump buyback recipients.
 if(agency)global.buybackFeeRecipients=[buyback,...[
  '9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7','GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL',
  '3BpXnfJaUTiwXnJNe7Ej1rcbzqTTQUvLShZaWazebsVR','5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6',
  'EHAAiTxcdDwQ3U4bU6YcMsQGaekdzLS3B5SmYo46kJtL','5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD',
  'A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW',
 ].map(k=>new PublicKey(k))];
 const globalLayout=PUMP_SDK.offlinePumpProgram.coder.accounts.accountLayouts.get('global'),globalBuffer=Buffer.alloc(4096),globalLength=globalLayout.layout.encode(global,globalBuffer);
 f.accounts.set(String(GLOBAL_PDA),{owner:PUMP_PROGRAM_ID,executable:false,lamports:1000000,data:Buffer.concat([Buffer.from(globalLayout.discriminator),globalBuffer.subarray(0,globalLength)])});
 const mint=input.mint.publicKey,payer=input.creator.publicKey,authority=new PublicKey(f.policy.generation.deployment.authority),program=f.policy.generation.deployment.programId,shares={creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0};
 const split=agency?agencyProtocolSplit():PROTOCOL_FEE_SPLIT;
 if(agency){
  const {address,bump}=deriveAgencyConfigV3(program),data=Buffer.alloc(117);
  agencyDiscriminator('AgencyConfigV3').copy(data);standardAgency.protocolUnits.forEach((units,i)=>data.writeUInt32LE(units,8+4*i));
  new PublicKey(standardAgency.promotionRecipient).toBuffer().copy(data,36);data.writeBigUInt64LE(BigInt(standardAgency.revision),68);
  data[76]=bump;encodeAgencyRules(standardAgency.rules).copy(data,77);
  f.accounts.set(String(address),{owner:new PublicKey(program),data,executable:false,lamports:2000000});
 }
 const router=agency?buildAgencyMintV3InitializeInstruction({programId:program,mint,creator:payer,authority,shares,selectedAgents:standardAgency.selectedAgents,configRevision:standardAgency.revision}):buildProtectedMintRouterV3InitializeInstruction({programId:program,mint,creator:payer,authority,shares,split:PROTOCOL_FEE_SPLIT}),reserve=launchReserveInstructions({programId:program,mint,payer,authority,reserveTokens:30000000,decimals:6}),uri=devnetLaunchMetadataUri(String(mint));
 const solAmount=getBuySolAmountFromTokenAmount({global,feeConfig:null,mintSupply:null,bondingCurve:null,amount:new BN(String(reserve.amount))});
 const pump=await PUMP_SDK.createV2AndBuyInstructions({global,mint,name:input.record.name,symbol:input.record.symbol,uri,creator:router.router.address,user:payer,amount:new BN(String(reserve.amount)),solAmount,mayhemMode:false,cashback:false,holderReward:false});
 pump[2].keys[pump[2].keys.length-1].pubkey=buyback;
 const instructions=[router.instruction,...pump,...reserve.instructions,...launchServiceFeeInstructions({payer,mint,quote})],blockhash=String(Keypair.fromSeed(new Uint8Array(32).fill(82)).publicKey);
 const addresses=[...new Map(instructions.flatMap(ix=>[ix.programId,...ix.keys.filter(k=>!k.isSigner).map(k=>k.pubkey)]).map(k=>[String(k),k])).values()],tableKey=Keypair.fromSeed(new Uint8Array(32).fill(83)).publicKey,table=new AddressLookupTableAccount({key:tableKey,state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses}}),header=Buffer.alloc(56);header.writeUInt32LE(1);header.writeBigUInt64LE(0xffffffffffffffffn,4);header.writeBigUInt64LE(1n,12);
 f.accounts.set(String(tableKey),{owner:AddressLookupTableProgram.programId,executable:false,lamports:1000000,data:Buffer.concat([header,...addresses.map(k=>k.toBuffer())])});
 const registration={chain:'solana',cluster:'devnet',mint:String(mint),creatorWallet:String(payer),communityAllocation:3,metadataUri:uri,feeDistribution:buildFeeDistributionPolicy(shares,{fundedSplit:split}),pumpFeeRoute:{scope:'per-mint-v3',router:String(router.router.address),programId:program,initialAuthority:String(authority),protocolSplit:split},...(agency?{marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:standardAgency.revision,selectedAgents:standardAgency.selectedAgents}}:{}),launchServiceFee:{quoteId:quote.id,policyHash:quote.policyHash,amountLamports:quote.amountLamports,recipient:quote.recipient}};
 function request(items=instructions,record=structuredClone(registration)){
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:payer,recentBlockhash:blockhash,instructions:items}).compileToV0Message([table]));tx.sign([input.creator,input.mint]);record.signature=bs58.encode(tx.signatures[0]);record.pumpFeeRoute.transaction=record.signature;record.policyStatement=launchPolicyStatement(record);record.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(record.policyStatement),input.creator.secretKey));
  return{mint:String(mint),preparationId:prepared.preparationId,serviceQuoteId:quote.id,transactionBase64:Buffer.from(tx.serialize()).toString('base64'),registration:record,lastValidBlockHeight:2000};
 }
 if(agency){
  const account=lamports=>({owner:PublicKey.default,lamports,executable:false,data:Buffer.alloc(0)});
  for(const k of [String(payer),String(authority),quote.recipient])f.accounts.set(k,account(4000000000));
  f.connection.simulateTransaction=async()=>({context:{slot:f.clock.slot+1},value:{err:null,accounts:[account(3900000000),account(4000000000+Number(quote.amountLamports)),account(4000000000)]}});
 }
 f.connection.getAccountInfoAndContext=async address=>({context:{slot:f.clock.slot+1},value:f.accounts.get(String(address))||null});
 f.connection.getAddressLookupTable=async address=>({context:{slot:f.clock.slot+1},value:String(address)===String(table.key)?table:null});
 f.connection.getLatestBlockhash=async()=>({blockhash,lastValidBlockHeight:2000});
 f.connection.getLatestBlockhashAndContext=async()=>({context:{slot:f.clock.slot+1},value:{blockhash,lastValidBlockHeight:2000}});
 f.connection.getBalanceAndContext=async()=>({context:{slot:f.clock.slot+1},value:4000000000});
 f.connection.getMinimumBalanceForRentExemption=async()=>1000;
 f.connection.getFeeForMessage=async message=>({context:{slot:f.clock.slot+1},value:message.header.numRequiredSignatures*5000});
 f.connection.isBlockhashValid=async()=>({context:{slot:f.clock.slot+1},value:true});f.connection.getBlockHeight=async()=>1000;
 f.connection.sendRawTransaction=async()=>{throw Error('No transport in bootstrap proof fixture.');};
 let developerBaseUnits;
 if(developerEscrow){
  const {buildCustodyStandardTransaction}=await import('../../src/features/launch/custody-standard-build.js');
  const {getInitialBuyQuote}=await import('../../launch-flow.js');
  const {standardDeveloperConfig}=await import('../../server/custody-standard-developer.mjs');
  const deployment=f.policy.generation.deployment,developerTokenLock=standardDeveloperConfig(deployment);
  const terms={name:input.record.name,symbol:input.record.symbol,communityAllocation:3,supply:1000000000,decimals:6,feeShares:shares,initialBuySol:0.1,developerLockSeconds:300};
  const developer=await getInitialBuyQuote({connection:f.connection,input:{...terms,reserveTokens:30000000}});
  developerBaseUnits=String(developer.amountBaseUnits);
  const built=await buildCustodyStandardTransaction({connection:f.connection,session:{address:String(payer)},mint:input.mint,input:terms,
   config:{ready:true,standardLaunch:true,cluster:'devnet',programId:program,initialAuthority:String(authority),programDataSha256:deployment.programDataSha256,
    protocolSplit:split,agency:registration.marketingAgency,reserve:{lookupTable:String(table.key),developerTokenLock}},
   metadata:{uri},quote,reviewedCost:{developerBuySol:terms.initialBuySol,developerBaseUnits,developerLockSeconds:terms.developerLockSeconds,buyMaximum:'10000000000'}});
  Object.assign(registration,built.registration);
  instructions.splice(0,instructions.length,...TransactionMessage.decompile(built.transaction.message,{addressLookupTableAccounts:[table]}).instructions);
 }
 return{...f,standardAgency,input,prepared,quote,quoteProducer,global,instructions,registration,request:request(),makeRequest:request,table,reserve,developerBaseUnits};
}
