import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {completePrivateTradeScan} from './trade-referral-scan-coverage.mjs';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {NATIVE_MINT,NATIVE_MINT_2022,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,unpackMint} from '@solana/spl-token';
import {createTradeReferralPolicy,allocateTradeReferralFee} from '../app-trade-referrals.js';
import {serviceFeeSnapshot} from './service-fees.mjs';
import {verifyAppTradeReferralPool} from './app-trade-referral-pool.mjs';
import {verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationRegistryContext,requireMutableDevnetGenerationContext,assertDevnetGenerationReleaseCurrent,assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
import {requireOwnedPostgresGenerationState,requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';
const originals=new WeakMap();
const fail=message=>{throw Object.assign(new Error('Devnet original trade quote '+message+'.'),{status:503,code:'DEVNET_GENERATION_ORIGINAL_QUOTE_REQUIRED'});};
const key=value=>{try{const result=new PublicKey(value);if(typeof value!=='string'||String(result)!==value||result.equals(PublicKey.default))fail('address is invalid');return result;}catch{fail('address is invalid');}};
const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
export function requireGenerationTradeQuoteInsertion({state,key:id,row}){const saved=originals.get(row);if(!saved||saved.state!==state||saved.id!==id||!isDeepStrictEqual(row,saved.quote))fail('requires private exact quote producer provenance');requireOwnedPostgresGenerationState(state,saved.context.store);assertDevnetGenerationStateCurrent(saved.context,state);}
export function createGenerationTradeQuoteProducer({context}){
 requireDevnetGenerationRegistryContext(context);const {policy,store,connection}=context,g=policy.generation,pin=g.appTradeFees,digests=devnetGenerationDigests(policy),binding=freeze({version:1,generationId:g.generationId,generationIdentityDigest:digests.generationIdentityDigest});
 function economic(state){
  const active=state.adminSettings?.protocolFeePolicy,fees=serviceFeeSnapshot(state),allocation=createTradeReferralPolicy(active?.split);
  if(active?.revision!==pin.policyRevision||fees.policy.tradeBps!==pin.tradeBps||devnetGenerationDigest({policy:allocation,policyRevision:active.revision,tradeBps:fees.policy.tradeBps})!==pin.policyHash)fail('published fee policy differs from immutable approved economics');return allocation;
 }
 async function prepare(input={}){
  requireMutableDevnetGenerationContext(context);
  input=structuredClone(input);
  if(!input||Object.keys(input).some(name=>!['trader','mint','side','quoteMint','quoteDecimals','quoteAmountRaw','feeRaw','poolAddress'].includes(name)))fail('input schema is invalid');
  const trader=String(key(input.trader)),mint=String(key(input.mint)),quoteMint=String(key(input.quoteMint||String(NATIVE_MINT)));
  if(!['buy','sell'].includes(input.side)||mint===quoteMint||quoteMint===String(NATIVE_MINT_2022)||[pin.treasury,pin.referralVault].includes(trader)||typeof input.quoteAmountRaw!=='string'||! /^(0|[1-9]\d{0,19})$/.test(input.quoteAmountRaw)||BigInt(input.quoteAmountRaw)<=0n||BigInt(input.quoteAmountRaw)>18446744073709551615n)fail('trade identity or exact amount is invalid');
  await assertDevnetGenerationReleaseCurrent(context);const native=await verifyDevnetGenerationNativeContext({policy,connection}),keys=[key(mint),...(quoteMint===String(NATIVE_MINT)?[]:[key(quoteMint)])],read=await connection.getMultipleAccountsInfoAndContext(keys,{commitment:'finalized',minContextSlot:native.slot});
  if(!Number.isSafeInteger(read?.context?.slot)||read.context.slot<native.slot||!Array.isArray(read.value)||read.value.length!==keys.length)fail('native asset context is unavailable');
  const tokens=read.value.map((account,index)=>{if(!account||account.executable!==false||![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>account.owner?.equals(program)))fail('native mint owner is unsupported');const token=unpackMint(keys[index],account,account.owner);if(!token.isInitialized)fail('native mint is uninitialized');return token;});
  const decimals=quoteMint===String(NATIVE_MINT)?9:tokens[1].decimals;if(input.quoteDecimals!==decimals||decimals>12||tokens[1]?.tlvData?.length)fail('native quote denomination or extensions differ');
  const poolAddress=input.poolAddress===undefined?null:String(key(input.poolAddress));if(poolAddress)await verifyAppTradeReferralPool({connection,poolAddress,mint,quoteMint});
  await assertDevnetGenerationReleaseCurrent(context);
  const created=Date.now(),repository=requireOwnedWalletReferralIdentityRepository(store);
  const snapshot=await repository.readUpline({binding:{generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest},wallet:trader,qualifiedAtMs:created});
  await assertDevnetGenerationReleaseCurrent(context);
  return store.update(state=>{
   requireOwnedPostgresGenerationState(state,store);assertDevnetGenerationStateCurrent(context,state);
   const allocationPolicy=economic(state),facts=repository.inspectUpline(snapshot),upline=facts.upline,fee=(BigInt(input.quoteAmountRaw)*BigInt(pin.tradeBps)+9999n)/10000n;
   if(upline.includes(pin.referralVault)||input.feeRaw!==undefined&&input.feeRaw!==String(fee))fail('recipient or reviewed app fee differs');
   const quote={id:randomUUID(),cluster:'devnet',trader,mint,side:input.side,quoteMint,quoteDecimals:decimals,...(tokens[1]?{quoteTokenProgram:String(read.value[1].owner)}:{}),quoteAmountRaw:input.quoteAmountRaw,tradeBps:pin.tradeBps,treasury:pin.treasury,referralVault:pin.referralVault,...allocateTradeReferralFee({feeRaw:String(fee),trader,upline,policy:allocationPolicy}),upline,referralSnapshotHash:facts.snapshotHash,policy:allocationPolicy,policyRevision:pin.policyRevision,...(poolAddress?{poolAddress}:{}),createdAt:new Date(created).toISOString(),expiresAt:new Date(created+300000).toISOString(),generationBinding:binding,createdUnderRuntimeReleaseDigest:digests.runtimeReleaseDigest,nativePreparationSlot:read.context.slot};
   const rows=Object.values(state.appTradeReferralQuotes||{}),owned=rows.filter(row=>row.trader===trader),day=quote.createdAt.slice(0,10),pending=rows.filter(row=>!state.appTradeReferralReceipts?.[row.id]?.finalized&&!completePrivateTradeScan(row,state.appTradeReferralScans?.[row.id]));
   if(owned.filter(row=>Date.parse(row.createdAt)>created-60000).length>=6||rows.filter(row=>row.createdAt?.slice(0,10)===day).length>=2000||pending.length>=500||pending.filter(row=>row.trader===trader).length>=20)throw Object.assign(Error('Previous trading quote limits require retrying later.'),{status:429});
   originals.set(quote,{context,state,id:quote.id,quote:structuredClone(quote)});state.appTradeReferralQuotes||={};state.appTradeReferralQuotes[quote.id]=quote;return freeze(quote);
  });
 }
 return Object.freeze({prepareTradeFeeQuote:prepare});
}
