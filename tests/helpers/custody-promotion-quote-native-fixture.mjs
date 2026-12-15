// Actual isolated PG/FILE/root-RO policies; fixed SDK-codec accountsMap RPC and
// synthetic Coingecko HTTP. This is NOT a validator/LiteSVM execution bank or a
// genuine market/provider-price observation. No key opening, signing or sends.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,AddressLookupTableProgram} from '@solana/web3.js';
import {AccountLayout,MintLayout,TOKEN_PROGRAM_ID,NATIVE_MINT,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,bondingCurvePda} from '@pump-fun/pump-sdk';
import {getPumpAmmProgram,PUMP_AMM_PROGRAM_ID,GLOBAL_CONFIG_PDA,canonicalPumpPoolPda,pumpPoolAuthorityPda} from '@pump-fun/pump-swap-sdk';
import BN from 'bn.js';
import {agencyDiscriminator,agencyProtocolUnits,deriveAgencyConfigV3} from '../../agency-mint-router-v3.js';
import {encodeAgencyRules} from '../../agency-rules-v3.js';
import {DEFAULT_AGENCY_RULES} from '../../config/agency-rules.js';
import {newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {richAssetsAddress} from '../../rich-assets.js';
import {devnetCustodyFixture} from './devnet-isolation-fixture.mjs';
import {createCustodyLaunchPromotionQuoteProducer} from '../../server/custody-launch-promotion-quote.mjs';
import {requireOwnedLaunchPromotionQuoteRepository} from '../../server/postgres-store.mjs';
export const promotionQuoteFixtureKey=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
const key=promotionQuoteFixtureKey,info=(owner,data)=>({owner:new PublicKey(owner),executable:false,data:Buffer.from(data),lamports:2000000});
const mintBytes=(decimals,supply=1000000000000000n)=>{const data=Buffer.alloc(MintLayout.span);MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,
 supply,decimals,isInitialized:true,freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);return data;};
const tokenBytes=(mint,owner,amount,native=false)=>{const data=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint,owner,amount,
 delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:native?1:0,isNative:native?2000000n:0n,
 delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},data);return data;};

export async function custodyPromotionQuoteNativeFixture(t,{market='pump-curve',residentReferences={},residentRuntimeReferences={},residentFinancialReferences={},selectedAppReferences={},walletIdentityReferences={},launchServiceLamports=null}={}){
 assert(['pump-curve','pump-swap'].includes(market));
 const richMint=key(70),pool=canonicalPumpPoolPda(richMint,NATIVE_MINT),payer=key(71),payerAta=getAssociatedTokenAddressSync(richMint,payer),
  standardAgency={revision:'42',promotionRecipient:String(key(84)),protocolUnits:agencyProtocolUnits(),selectedAgents:newLaunchAgencySelection(),rules:DEFAULT_AGENCY_RULES};
 const f=await devnetCustodyFixture(t,{launchServicePolicy:true,launchServiceLamports,standardAgency,residentReferences,residentRuntimeReferences,residentFinancialReferences,selectedAppReferences,walletIdentityReferences,
  promotionLaunchPolicy:{fundedMint:String(richMint),configuredPool:String(pool),richAssetsRevision:'9'}});
 assert.equal(f.residentEnv.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED,'true');
 const program=new PublicKey(f.policy.generation.deployment.programId),http={priceUsd:100,requests:[]},clock=(await f.control.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms;
 const bank={blockTime:Math.floor(Number(clock)/1000),reads:0,sends:0};
 t.mock.method(globalThis,'fetch',async url=>{
  http.requests.push(String(url));assert.equal(String(url),'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd','No external request outside the fixed synthetic Coingecko reader.');
  return{ok:true,json:async()=>({solana:{usd:http.priceUsd}})};
 });
 f.accounts.set(String(richMint),info(TOKEN_PROGRAM_ID,mintBytes(6)));f.accounts.set(String(payerAta),info(TOKEN_PROGRAM_ID,tokenBytes(richMint,payer,1000000000000000n)));
 const curve={virtualTokenReserves:new BN('1073000000000000'),virtualQuoteReserves:new BN('30000000000'),realTokenReserves:new BN('793100000000000'),
  realQuoteReserves:new BN(0),tokenTotalSupply:new BN('1000000000000000'),complete:market==='pump-swap',creator:key(72),isMayhemMode:false,isCashbackCoin:false,
  quoteMint:NATIVE_MINT,creatorFeeBps:new BN(0),canEditCreatorFee:false,isHolderReward:false,creatorFee:new BN(0),protocolFees:new BN(0),depth:0,
  initialVirtualQuoteReserves:new BN('30000000000'),postCompleteBaseOut:new BN(0),postCompleteQuoteIn:new BN(0)};
 f.accounts.set(String(bondingCurvePda(richMint)),info(PUMP_PROGRAM_ID,await PUMP_SDK.offlinePumpProgram.coder.accounts.encode('bondingCurve',curve)));
 const rich=Buffer.alloc(177);Buffer.from('aac69639f52c60c5','hex').copy(rich);richMint.toBuffer().copy(rich,8);pool.toBuffer().copy(rich,40);TOKEN_PROGRAM_ID.toBuffer().copy(rich,72);
 rich.writeBigUInt64LE(9n,104);key(73).toBuffer().copy(rich,113);
 for(const revision of [null,'9'])f.accounts.set(String(richAssetsAddress(program,revision)),info(program,rich));
 const {address:agencyAddress,bump}=deriveAgencyConfigV3(program),agency=Buffer.alloc(117);agencyDiscriminator('AgencyConfigV3').copy(agency);
 standardAgency.protocolUnits.forEach((units,i)=>agency.writeUInt32LE(units,8+4*i));new PublicKey(standardAgency.promotionRecipient).toBuffer().copy(agency,36);
 agency.writeBigUInt64LE(BigInt(standardAgency.revision),68);agency[76]=bump;encodeAgencyRules(standardAgency.rules).copy(agency,77);f.accounts.set(String(agencyAddress),info(program,agency));
 const lookup=new PublicKey(f.residentEnv.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE),lookupData=Buffer.alloc(56);lookupData.writeUInt32LE(1);lookupData.writeBigUInt64LE(0xffffffffffffffffn,4);
 f.accounts.set(String(lookup),info(AddressLookupTableProgram.programId,lookupData));
 if(market==='pump-swap'){
  // Maintained SDK encoders/decoder paths, with the actual canonical pool PDA
  // creator/index relation. No mocked SDK quote or caller price loader.
  const sdk=getPumpAmmProgram({}),coder=sdk.coder.accounts,idl=sdk.idl;
  const zero=type=>typeof type==='string'?type==='pubkey'?key(74):type==='bool'?false:['u8','u16','u32','i8','i16','i32'].includes(type)?0:new BN(0)
   :type.array?Array.from({length:type.array[1]},()=>zero(type.array[0])):type.vec?[]:type.option?null:Object.fromEntries(idl.types.find(row=>row.name===type.defined.name).type.fields.map(field=>[field.name,zero(field.type)]));
  const struct=name=>Object.fromEntries(idl.types.find(row=>row.name===name).type.fields.map(field=>[field.name,zero(field.type)])),global=struct('globalConfig');
  Object.assign(global,{lpFeeBasisPoints:new BN(20),protocolFeeBasisPoints:new BN(5),coinCreatorFeeBasisPoints:new BN(5),protocolFeeRecipients:Array(8).fill(key(75)),buybackFeeRecipients:Array(8).fill(key(76))});
  const baseAta=getAssociatedTokenAddressSync(richMint,pool,true),quoteAta=getAssociatedTokenAddressSync(NATIVE_MINT,pool,true),poolState=struct('pool');
  Object.assign(poolState,{index:0,creator:pumpPoolAuthorityPda(richMint),baseMint:richMint,quoteMint:NATIVE_MINT,lpMint:key(77),poolBaseTokenAccount:baseAta,
   poolQuoteTokenAccount:quoteAta,lpSupply:new BN(1000000),coinCreator:key(78),virtualQuoteReserves:new BN(2000000000)});
  f.accounts.set(String(GLOBAL_CONFIG_PDA),info(PUMP_AMM_PROGRAM_ID,await coder.encode('globalConfig',global)));
  f.accounts.set(String(pool),info(PUMP_AMM_PROGRAM_ID,await coder.encode('pool',poolState)));
  f.accounts.set(String(baseAta),info(TOKEN_PROGRAM_ID,tokenBytes(richMint,pool,1000000000000n)));
  f.accounts.set(String(quoteAta),info(TOKEN_PROGRAM_ID,tokenBytes(NATIVE_MINT,pool,10000000000n,true)));
  f.accounts.set(String(NATIVE_MINT),info(TOKEN_PROGRAM_ID,mintBytes(9,0n)));
 }
 const baseRead=f.connection.getMultipleAccountsInfoAndContext;
 f.connection.getMultipleAccountsInfoAndContext=async(addresses,options)=>{bank.reads++;return baseRead(addresses,options);};
 f.connection.getMultipleAccountsInfo=async addresses=>addresses.map(address=>f.accounts.get(String(address))||null);
 f.connection.getParsedAccountInfo=async address=>{assert.equal(String(address),String(richMint));return{context:{slot:f.clock.slot},value:{data:{parsed:{info:{decimals:f.accounts.get(String(richMint)).data[44]}}}}};};
 f.connection.getBlockTime=async()=>bank.blockTime;
 for(const method of ['sendRawTransaction','sendTransaction'])f.connection[method]=async()=>{bank.sends++;assert.fail('No transport in private quote qualification.');};
 const producer=createCustodyLaunchPromotionQuoteProducer({custodyResident:f.custodyOwner}),repository=requireOwnedLaunchPromotionQuoteRepository(f.writerStore);
 t.after(async()=>{producer.stop();await producer.drain();});
 const input={mint:String(key(79)),payer:String(payer),tier:'pro'};
 const rows=async()=>{const result=await f.control.query("SELECT entity_key,payload FROM funded_private.sealed_entities WHERE bucket='launchPromotionQuotes' ORDER BY entity_key");return result.rows;};
 return{...f,producer,repository,richMint,pool,payer,payerAta,lookup,agencyAddress,http,bank,input,rows,
  checksum:()=>createHash('sha256').update(f.accounts.get(String(richMint)).data).digest('hex')};
}
