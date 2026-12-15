// Actual isolated owners, pinned policies and generated QA authority. All RPC
// effects below are synthetic SDK-codec accounts/receipts, NOT VM execution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {Connection,PublicKey,SystemProgram,TransactionMessage,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {MintLayout,AccountLayout,TOKEN_2022_PROGRAM_ID,TOKEN_PROGRAM_ID,createBurnCheckedInstruction} from '@solana/spl-token';
import {GLOBAL_PDA,PUMP_SDK,PUMP_PROGRAM_ID,pumpIdl,bondingCurvePda,getBuySolAmountFromTokenAmount} from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import bs58 from 'bs58';
import {custodyPromotionQuoteNativeFixture,promotionQuoteFixtureKey as key} from './custody-promotion-quote-native-fixture.mjs';
import {mountLaunchFixtureAuthority} from './custody-source-physical-fixture.mjs';
import {launchPreparationRequest} from './devnet-generation-launch-event.mjs';
import {W4_PUMP_BUYBACK_RECIPIENTS} from './w4-pump-buyback-recipients.mjs';
import {readCustodyLaunchServicePolicy,readCustodyPolicyFile} from '../../server/custody-launch-service-quote.mjs';
import {requireDevnetGenerationAdmission} from '../../server/devnet-generation-admission.mjs';
import {createCustodyPromotionLaunchIntake} from '../../server/custody-launch-promotion-intake.mjs';
import {createCustodyPreparationProducer} from '../../server/custody-preparation-producer.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {createCustodyResidentExecution} from '../../server/custody-resident-execution.mjs';
import {decodeCustodyWire} from '../../server/custody-native-costs.mjs';
import {buildAgencyMintV3InitializeInstruction,deriveAgencyPolicyV3,agencyDiscriminator,agencySelectionMask} from '../../agency-mint-router-v3.js';
import {deriveMintRouterV3,directedGrossUnits} from '../../mint-router-v3.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {FEE_ROUTER_POLICY_HASH_HEX} from '../../fee-router.js';
import {launchReserveInstructions} from '../../launch-community-reserve.js';
import {devnetLaunchMetadataUri} from '../../devnet-metadata.js';
const info=(owner,data,lamports=1000)=>({owner:new PublicKey(owner),data:Buffer.from(data),executable:false,lamports});
const accountBytes=(mint,owner,amount)=>{const data=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint,owner,amount,delegateOption:0,delegate:PublicKey.default,state:1,
 isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);return data;};

export async function custodyPromotionLaunchNativeFixture(t,{residentRuntimeReferences={},residentFinancialReferences={},selectedAppReferences={},walletIdentityReferences={},launchServiceLamports=null}={}){
 const {keyFile}=await mountLaunchFixtureAuthority(t),f=await custodyPromotionQuoteNativeFixture(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:keyFile},residentRuntimeReferences,residentFinancialReferences,selectedAppReferences,walletIdentityReferences,launchServiceLamports});
 const store=f.writerStore,{context}=requireDevnetGenerationAdmission(f.generation),base=readCustodyLaunchServicePolicy(context),pin=readCustodyPolicyFile(context.env.FUNDED_LAUNCH_PROMOTION_POLICY_FILE,context.env.FUNDED_LAUNCH_PROMOTION_POLICY_SHA256);
 assert.equal(context.env.DEVNET_METADATA_ORIGIN,'https://funded.vip','Fixture must pin the private metadata origin before bootstrap.');
 const generated=await launchPreparationRequest({...f,store},{creatorSeed:71,mintSeed:79,symbol:'PROMO'}),mint=generated.mint.publicKey,payer=generated.creator.publicKey,program=new PublicKey(f.policy.generation.deployment.programId),authority=new PublicKey(f.policy.generation.deployment.authority);
 const counts={creatorSend:0,vaultSend:0,keyOpen:0},transactions=new Map(),owners=[],open=fs.openSync;
 t.mock.method(fs,'openSync',function(...args){if(args[0]===keyFile)counts.keyOpen++;return open.apply(this,args);});syncBuiltinESMExports();
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 for(const account of f.accounts.values())account.lamports??=2000000;
 for(const address of [payer,authority,new PublicKey(base.recipient)])f.accounts.set(String(address),info(SystemProgram.programId,Buffer.alloc(0),String(address)===String(payer)?100000000000:4000000000));
 const fee=key(81),global={},camel=name=>name.replace(/_([a-z])/g,(_,letter)=>letter.toUpperCase()),zero=type=>typeof type==='object'?Array.from({length:type.array[1]},()=>zero(type.array[0])):type==='pubkey'?fee:type==='bool'?false:type==='u8'?0:new BN(0);
 for(const field of pumpIdl.types.find(type=>type.name==='Global').type.fields)global[camel(field.name)]=zero(field.type);
 Object.assign(global,{initialized:true,tokenTotalSupply:new BN('1000000000000000'),initialVirtualTokenReserves:new BN('1073000000000000'),initialVirtualSolReserves:new BN('30000000000'),
  initialVirtualQuoteReserves:new BN('30000000000'),initialRealTokenReserves:new BN('793100000000000'),feeBasisPoints:new BN(100),creatorFeeBasisPoints:new BN(50),feeRecipient:fee,
  feeRecipients:Array(7).fill(fee),reservedFeeRecipient:fee,reservedFeeRecipients:Array(7).fill(fee),buybackFeeRecipients:W4_PUMP_BUYBACK_RECIPIENTS.map(value=>new PublicKey(value)),createV2Enabled:true});
 const layout=PUMP_SDK.offlinePumpProgram.coder.accounts.accountLayouts.get('global'),buffer=Buffer.alloc(4096),length=layout.layout.encode(global,buffer);
 f.accounts.set(String(GLOBAL_PDA),info(PUMP_PROGRAM_ID,Buffer.concat([Buffer.from(layout.discriminator),buffer.subarray(0,length)]),1000000));
 const shares={creatorWalletPercent:40,holderAirdropPercent:40,solClaimPercent:0},router=buildAgencyMintV3InitializeInstruction({programId:program,mint,creator:payer,authority,shares,selectedAgents:pin.promotionAgency.selectedAgents,configRevision:pin.promotionAgency.revision}),
  reserve=launchReserveInstructions({mint,payer,programId:program,authority,reserveTokens:30000000,decimals:6}),uri=devnetLaunchMetadataUri(String(mint),'https://funded.vip'),
  sol=getBuySolAmountFromTokenAmount({global,feeConfig:null,mintSupply:null,bondingCurve:null,amount:new BN(String(reserve.amount))});
 const pump=await PUMP_SDK.createV2AndBuyInstructions({global,mint,name:generated.record.name,symbol:generated.record.symbol,uri,creator:router.router.address,user:payer,
  amount:new BN(String(reserve.amount)),solAmount:sol,mayhemMode:false,cashback:false,holderReward:false});
 // Lookup planning is construction data only. The real intake independently
 // prices, builds and asks the independent creator verifier to approve later.
 const planning=[createBurnCheckedInstruction(f.payerAta,f.richMint,payer,1n,6,[],TOKEN_PROGRAM_ID),router.instruction,...pump,...reserve.instructions],
  addresses=[...new Set(planning.flatMap(ix=>[String(ix.programId),...ix.keys.filter(meta=>!meta.isSigner).map(meta=>String(meta.pubkey))]).concat([base.recipient,'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',...W4_PUMP_BUYBACK_RECIPIENTS]))].filter(address=>address!==String(mint)&&address!==String(payer)).map(address=>new PublicKey(address));
 const table=new AddressLookupTableAccount({key:f.lookup,state:{deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses}}),header=Buffer.alloc(56);header.writeUInt32LE(1);header.writeBigUInt64LE(0xffffffffffffffffn,4);header.writeBigUInt64LE(1n,12);
 f.accounts.set(String(f.lookup),info(AddressLookupTableProgram.programId,Buffer.concat([header,...addresses.map(address=>address.toBuffer())]),1000000));
 const created=[mint,bondingCurvePda(mint),router.router.address,deriveAgencyPolicyV3(program,mint).address,reserve.source,reserve.destination].map(String),blockhash=String(key(90)),snapshot=()=>({slot:f.clock.slot+1});
 const keysOf=message=>message.version===0?[...message.staticAccountKeys,...message.resolveAddressTableLookups([table]).writable,...message.resolveAddressTableLookups([table]).readonly].map(String):message.accountKeys.map(String);
 const creatorAccounting=message=>{
  const keys=keysOf(message),pre=keys.map(address=>f.accounts.get(address)?.lamports||0),post=[...pre],credit=(address,amount)=>{const index=keys.indexOf(String(address));assert(index>=0);post[index]+=amount;};
  const rent=created.filter(address=>keys.includes(address)&&pre[keys.indexOf(address)]===0);for(const address of rent)credit(address,1000);
  credit(bondingCurvePda(mint),Number(sol));if(base.serviceFees.policy.launchLamports!=='0')credit(base.recipient,Number(base.serviceFees.policy.launchLamports));
  const debit=10000+rent.length*1000+Number(sol)+Number(base.serviceFees.policy.launchLamports);post[0]-=debit;
  assert.equal(pre.reduce((sum,value,n)=>sum+BigInt(value)-BigInt(post[n]),0n),10000n);return{keys,pre,post,debit};
 };
 Object.assign(f.connection,{
  getAccountInfoAndContext:async address=>({context:snapshot(),value:f.accounts.get(String(address))||null}),getAddressLookupTable:async address=>({context:snapshot(),value:String(address)===String(table.key)?table:null}),
  getLatestBlockhashAndContext:async()=>({context:snapshot(),value:{blockhash,lastValidBlockHeight:2000}}),getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:2000}),
  isBlockhashValid:async()=>({context:snapshot(),value:true}),getBlockHeight:async()=>1000,getMinimumBalanceForRentExemption:async()=>1000,
  getBalanceAndContext:async address=>({context:snapshot(),value:f.accounts.get(String(address))?.lamports||0}),getFeeForMessage:async message=>({context:snapshot(),value:message.header.numRequiredSignatures*5000}),
  getSignatureStatus:Connection.prototype.getSignatureStatus,getTransaction:async signature=>transactions.get(signature)||null,getSignatureStatuses:async list=>({context:snapshot(),value:list.map(signature=>{const tx=transactions.get(signature);return tx?{confirmationStatus:'finalized',err:tx.meta.err,slot:tx.slot}:null;})}),
  simulateTransaction:async(transaction,options)=>{assert.equal(transaction.message.version,0);const accounting=creatorAccounting(transaction.message),addresses=options.accounts.addresses;
   assert.deepEqual(addresses,(base.serviceFees.policy.launchLamports==='0'?[payer,authority]:[payer,new PublicKey(base.recipient),authority]).map(String));
   return{context:snapshot(),value:{err:null,accounts:addresses.map(address=>({...f.accounts.get(address),lamports:accounting.post[accounting.keys.indexOf(address)]}))}};},
 });
 function landCreator(wire){
  const tx=wire.transaction,signatures=tx.signatures.map(signature=>bs58.encode(signature)),accounting=creatorAccounting(tx.message),keys=accounting.keys,token=(address,tokenMint,owner,amount,tokenProgram)=>({accountIndex:keys.indexOf(String(address)),mint:String(tokenMint),owner:String(owner),programId:String(tokenProgram),uiTokenAmount:{amount:String(amount),decimals:6}});
  const instruction=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:[table]}).instructions[0],amount=Buffer.from(instruction.data).readBigUInt64LE(1),rich=f.accounts.get(String(f.richMint)),ata=f.accounts.get(String(f.payerAta)),before=ata.data.readBigUInt64LE(64);
  assert(instruction.programId.equals(TOKEN_PROGRAM_ID)&&instruction.data[0]===15&&amount>0n&&before>=amount);
  const preTokenBalances=[token(f.payerAta,f.richMint,payer,before,TOKEN_PROGRAM_ID)];ata.data.writeBigUInt64LE(before-amount,64);rich.data.writeBigUInt64LE(rich.data.readBigUInt64LE(36)-amount,36);
  const mintBytes=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000000000n,decimals:6,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},mintBytes);f.accounts.set(String(mint),info(TOKEN_2022_PROGRAM_ID,mintBytes));
  const curve={virtualTokenReserves:new BN('1073000000000000'),virtualQuoteReserves:new BN('30000000000'),realTokenReserves:new BN('793100000000000'),realQuoteReserves:new BN(0),tokenTotalSupply:new BN('1000000000000000'),complete:false,creator:router.router.address,
   isMayhemMode:false,isCashbackCoin:false,quoteMint:PublicKey.default,creatorFeeBps:new BN(0),canEditCreatorFee:false,isHolderReward:false,creatorFee:new BN(0),protocolFees:new BN(0),depth:0,initialVirtualQuoteReserves:new BN('30000000000'),postCompleteBaseOut:new BN(0),postCompleteQuoteIn:new BN(0)};
  const slot=f.clock.slot+10,at=f.bank.blockTime+1;
  const routerBytes=Buffer.alloc(106),derived=deriveMintRouterV3(program,mint);Buffer.from('FUNDMNT3').copy(routerBytes);routerBytes[8]=3;Buffer.from(FEE_ROUTER_POLICY_HASH_HEX,'hex').copy(routerBytes,9);authority.toBuffer().copy(routerBytes,41);mint.toBuffer().copy(routerBytes,73);routerBytes[105]=derived.bump;f.accounts.set(String(derived.address),info(program,routerBytes));
  const agencyPolicy=deriveAgencyPolicyV3(program,mint),bytes=Buffer.alloc(663),agency=pin.promotionAgency;agencyDiscriminator('MintAgencyPolicyV3').copy(bytes);mint.toBuffer().copy(bytes,8);payer.toBuffer().copy(bytes,40);authority.toBuffer().copy(bytes,72);
  agency.protocolUnits.forEach((units,n)=>bytes.writeUInt32LE(units,104+4*n));directedGrossUnits(shares).forEach((units,n)=>bytes.writeUInt32LE(units,268+4*n));bytes[304]=agencySelectionMask(agency.selectedAgents);
  new PublicKey(agency.promotionRecipient).toBuffer().copy(bytes,342);bytes.writeBigUInt64LE(BigInt(agency.revision),374);bytes[382]=agencyPolicy.bump;encodeAgencyRules(agency.rules).copy(bytes,623);f.accounts.set(String(agencyPolicy.address),info(program,bytes));
  f.accounts.set(String(reserve.source),info(TOKEN_2022_PROGRAM_ID,accountBytes(mint,payer,0n)));f.accounts.set(String(reserve.destination),info(TOKEN_2022_PROGRAM_ID,accountBytes(mint,reserve.vault,reserve.amount)));
  const event={name:generated.record.name,symbol:generated.record.symbol,uri,mint,bondingCurve:bondingCurvePda(mint),user:payer,creator:router.router.address,timestamp:new BN(at),virtualTokenReserves:new BN('1073000000000000'),virtualSolReserves:new BN('30000000000'),realTokenReserves:new BN('793100000000000'),tokenTotalSupply:new BN('1000000000000000'),tokenProgram:TOKEN_2022_PROGRAM_ID,isMayhemMode:false,isCashbackEnabled:false,quoteMint:PublicKey.default,virtualQuoteReserves:new BN('30000000000'),creatorFeeBps:new BN(0),isHolderReward:false,depth:0};
  const eventLayout=PUMP_SDK.offlinePumpProgram.coder.events.layouts.get('createEvent'),eventBuffer=Buffer.alloc(2048),eventLength=eventLayout.layout.encode(event,eventBuffer),encoded=Buffer.concat([Buffer.from(pumpIdl.events.find(row=>row.name==='CreateEvent').discriminator),eventBuffer.subarray(0,eventLength)]).toString('base64');
  const native={slot,blockTime:at,transaction:{message:tx.message,signatures},meta:{err:null,fee:10000,preBalances:accounting.pre,postBalances:accounting.post,loadedAddresses:tx.message.resolveAddressTableLookups([table]),
   innerInstructions:[],logMessages:[`Program ${PUMP_PROGRAM_ID} invoke [1]`,`Program data: ${encoded}`,`Program ${PUMP_PROGRAM_ID} success`],preTokenBalances,
   postTokenBalances:[token(f.payerAta,f.richMint,payer,before-amount,TOKEN_PROGRAM_ID),token(reserve.source,mint,payer,0n,TOKEN_2022_PROGRAM_ID),token(reserve.destination,mint,reserve.vault,reserve.amount,TOKEN_2022_PROGRAM_ID)]}};
  return PUMP_SDK.offlinePumpProgram.coder.accounts.encode('bondingCurve',curve).then(data=>{f.accounts.set(String(bondingCurvePda(mint)),info(PUMP_PROGRAM_ID,data));
   keys.forEach((address,n)=>{const account=f.accounts.get(address);if(account)account.lamports=accounting.post[n];});transactions.set(signatures[0],native);f.clock.slot=slot+100;return signatures[0];});
 }
 function landVault(wire){
  const message=wire.transaction.message,keys=keysOf(message),pre=keys.map(address=>f.accounts.get(address)?.lamports||0),[vault,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),authority.toBuffer(),mint.toBuffer()],program);
  assert(!f.accounts.has(String(vault)));const data=Buffer.alloc(73);createHash('sha256').update('account:RewardVault').digest().subarray(0,8).copy(data);authority.toBuffer().copy(data,8);mint.toBuffer().copy(data,40);data[72]=bump;
  f.accounts.set(String(vault),info(program,data,1000));f.accounts.get(String(authority)).lamports-=6000;
  const post=keys.map(address=>f.accounts.get(address)?.lamports||0),signature=bs58.encode(wire.transaction.signatures[0]),slot=f.clock.slot+10;
  assert.equal(pre.reduce((sum,value,n)=>sum+BigInt(value)-BigInt(post[n]),0n),5000n);
  transactions.set(signature,{slot,blockTime:f.bank.blockTime+2,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:post,loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}});f.clock.slot=slot+100;return signature;
 }
 const journal=createCustodyReservationJournal({store,generation:f.generation});owners.push(journal);
 f.connection.sendRawTransaction=async bytes=>{
  const wire=decodeCustodyWire(Buffer.from(bytes).toString('base64'));
  if(wire.transaction.message.version===0){counts.creatorSend++;assert.equal(counts.creatorSend,1);assert.equal(counts.keyOpen,0);await landCreator(wire);throw Error('SYNTHETIC CREATOR ACK LOST AFTER ACCEPTANCE');}
  counts.vaultSend++;assert.equal(counts.vaultSend,1);assert.equal(counts.keyOpen,1);const rows=(await f.control.query('SELECT payload FROM funded_private.custody_reservations')).rows.map(row=>row.payload),saved=rows.find(row=>row.original?.transactionBase64===Buffer.from(bytes).toString('base64'));
  assert(saved&&saved.transport.status==='reserved','Exact signed vault original and one transport hold must be durable before synthetic acceptance.');landVault(wire);throw Error('SYNTHETIC VAULT ACK LOST AFTER ACCEPTANCE');
 };
 const newIntake=()=>{const owner=createCustodyPromotionLaunchIntake({custodyResident:f.custodyOwner});owners.push(owner);return owner;},newExecution=async()=>{const owner=await createCustodyResidentExecution({resident:f.custodyOwner});owners.push(owner);return owner;},preparations=createCustodyPreparationProducer({custodyResident:f.custodyOwner});owners.push(preparations);
 t.after(async()=>{for(const owner of owners){owner.stop();await owner.drain();}});
 return{...f,store,generated,base,pin,global,table,reserve,counts,transactions,keyFile,journal,preparations,newIntake,newExecution,solAmount:String(sol),
  input:{name:generated.record.name,symbol:generated.record.symbol,supply:1000000000,decimals:6,communityAllocation:3,promotionTier:'pro',initialBuySol:0,feeShares:shares}};
}
