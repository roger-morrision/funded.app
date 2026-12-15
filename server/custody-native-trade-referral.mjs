// A level is payable only from one finalized, generation-owned trade event.
// The wallet pays the network fee and approves the dedicated vault transfer.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,unpackAccount,unpackMint,
 ACCOUNT_SIZE,getAccountLen,ExtensionType,getExtensionTypes} from '@solana/spl-token';
import {verifyWalletPaidClaim} from './wallet-paid-claim.mjs';
import {tradeReferralClaimInstructions} from './app-trade-referral-claims.mjs';
import {requireDevnetGenerationAdmission,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';
import {custodyHash} from './custody-native-costs.mjs';

function tokenIdentity(quote,vault,wallet){
 if(quote.quoteMint===String(NATIVE_MINT)){assert.equal(quote.quoteDecimals,9);return {};}
 const mint=new PublicKey(quote.quoteMint),program=new PublicKey(quote.quoteTokenProgram);
 assert([TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(p=>p.equals(program))&&!mint.equals(NATIVE_MINT_2022));
 const ata=owner=>String(getAssociatedTokenAddressSync(mint,new PublicKey(owner),true,program));
 return {tokenProgram:String(program),tokenSource:ata(vault),tokenDestination:ata(wallet)};
}
async function tokenCost(connection,facts,at,createDestination){
 if(!facts.tokenProgram)return {slot:facts.slot,rent:0};
 const program=new PublicKey(facts.tokenProgram),keys=[facts.quoteMint,facts.tokenSource,facts.tokenDestination].map(k=>new PublicKey(k));
 const read=await connection.getMultipleAccountsInfoAndContext(keys,at);
 assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=at.minContextSlot&&read.value.length===3);
 const [mintInfo,source,destination]=read.value;
 assert(mintInfo?.executable===false);
 const mint=unpackMint(keys[0],mintInfo,program);
 assert(mint.isInitialized&&mint.decimals===facts.quoteDecimals&&!mint.tlvData.length);
 const account=(i,info,owner)=>{
  assert(info?.executable===false);
  const row=unpackAccount(keys[i],info,program);
  assert(row.isInitialized&&!row.isFrozen&&!row.isNative&&row.mint.equals(keys[0])&&String(row.owner)===owner
   &&getExtensionTypes(row.tlvData).every(t=>t===ExtensionType.ImmutableOwner));
  return row;
 };
 const vault=account(1,source,facts.vault);
 assert(!vault.delegate&&!vault.closeAuthority&&vault.amount>=BigInt(facts.amountRaw));
 if(destination)account(2,destination,facts.wallet);
 else assert(createDestination,'Transfer-only approval cannot recreate a missing recipient ATA.');
 const size=program.equals(TOKEN_2022_PROGRAM_ID)?getAccountLen([ExtensionType.ImmutableOwner]):ACCOUNT_SIZE;
 const rent=createDestination?await connection.getMinimumBalanceForRentExemption(size,'finalized'):0;
 assert(Number.isSafeInteger(rent)&&(createDestination?rent>0:rent===0));
 return {slot:read.context.slot,rent};
}
function verifyTokenMovement(meta,keys,facts,amount,maximumRent){
 const from=keys.indexOf(facts.tokenSource),to=keys.indexOf(facts.tokenDestination);
 assert(from>1&&to>1&&from!==to);
 const before=meta.preTokenBalances,after=meta.postTokenBalances;
 const existed=before.some(row=>row.accountIndex===to);
 assert(before.length===(existed?2:1)&&after.length===2);
 // An idempotent create may find an ATA created (or pre-funded with SOL)
 // between approval and landing. Only the exact remaining rent can be charged.
 const initial=BigInt(meta.preBalances[to]);
 if(!existed)assert(maximumRent>0n,'No recipient account creation was approved.');
 const rent=existed||initial>=maximumRent?0n:maximumRent-initial;
 const units=(rows,index,owner)=>{
  const row=rows.find(r=>r.accountIndex===index);
  assert(row?.owner===owner&&row.programId===facts.tokenProgram&&row.mint===facts.quoteMint&&row.uiTokenAmount.decimals===facts.quoteDecimals
   &&typeof row.uiTokenAmount.amount==='string'&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount.amount));
  return BigInt(row.uiTokenAmount.amount);
 };
 assert.equal(units(before,from,facts.vault)-units(after,from,facts.vault),amount);
 assert.equal(units(after,to,facts.wallet)-(existed?units(before,to,facts.wallet):0n),amount);
 return {destination:to,rent};
}
export async function fundedTradeLevel({generation,store,quoteId,level,wallet}){
 const {policy,context}=requireDevnetGenerationAdmission(generation),g=policy.generation,pin=g.appTradeFees;
 assert(context.custodyBootstrap&&context.store===store&&context.env.FUNDED_APP_TRADE_REFERRALS_ENABLED==='true'&&[1,2,3].includes(level));
 const state=await store.read(),receipt=state.appTradeReferralReceipts?.[quoteId],quote=receipt?.quote,item=quote?.levels?.find(row=>row.level===level);
 if(!item||wallet!==item.recipient)throw Object.assign(Error('Only the funded referral recipient can claim this level.'),{status:403});
 assert(receipt.finalized&&receipt.balanceDeltaVerified&&receipt.status==='finalized'&&quote.id===quoteId&&quote.cluster==='devnet'
  &&quote.referralVault===pin.referralVault&&pin.treasury===quote.treasury
  &&quote.upline[level-1]===wallet&&BigInt(item.amountRaw)>0n&&BigInt(item.amountRaw)<=BigInt(quote.referralRaw)
  &&![g.deployment.authority,g.deployment.keeper,pin.referralVault].includes(wallet));
 const source={kind:'app-trade-fee',quoteId,signature:receipt.signature},native=await generation.inspectSource({source});
 const repository=requireOwnedWalletReferralIdentityRepository(store),{generationId,generationIdentityDigest}=generation.publicDescriptor();
 const snapshot=await repository.readUpline({binding:{generationId,generationIdentityDigest},wallet:quote.trader,qualifiedAtMs:Date.parse(quote.createdAt)});
 const verified=repository.inspectUpline(snapshot);
 assert(verified.snapshotHash===quote.referralSnapshotHash&&same(verified.upline,quote.upline),'Original sealed referral attribution differs.');
 const facts={...source,sourceHash:native.sourceHash,slot:native.native.slot,level,wallet,vault:pin.referralVault,amountRaw:item.amountRaw,mint:quote.mint,quoteMint:quote.quoteMint,quoteDecimals:quote.quoteDecimals,
  ...tokenIdentity(quote,pin.referralVault,wallet),referralSnapshotHash:verified.snapshotHash};
 return {facts,quote,item};
}
export async function tradeLevelInstructions(connection,{facts,quote,item},createDestination){
 const signer={publicKey:new PublicKey(facts.vault)};
 const {instructions}=await tradeReferralClaimInstructions(connection,quote,item,signer,facts.wallet,{selected:true,createDestination});
 return instructions;
}
export function tradeClaimRequest(generation,facts,transactionBase64){
 const {policy}=requireDevnetGenerationAdmission(generation),g=policy.generation,{generationId,generationIdentityDigest}=generation.publicDescriptor();
 const {quoteId,signature,sourceHash,level,wallet}=facts,{programId,programDataSha256,authority}=g.deployment;
 const intentId='app-trade-referral:'+quoteId+':'+level;
 return {version:1,generationId,generationIdentityDigest,genesisHash:g.genesisHash,authority,family:'reward',phase:'trade-referral',
  intentId,intentHash:custodyHash(facts),resourceKey:facts.tokenProgram?'app-trade-referral-token:'+facts.tokenSource:intentId,sources:[{kind:'app-trade-fee',quoteId,signature,sourceHash}],
  receivingWallets:[wallet],adapter:{kind:'trade-referral-claim-v1',input:{level,programId,programDataSha256}},transactionBase64};
}
export async function verifyTradeClaimQuote({context,request,wire}){
 const {generation,store,connection}=context,level=request.adapter.input.level,wallet=request.receivingWallets[0];
 const funded=await fundedTradeLevel({generation,store,level,wallet,quoteId:request.sources[0].quoteId}),{facts}=funded;
 assert(same(request,tradeClaimRequest(generation,facts,request.transactionBase64))&&same(wire.requiredSigners,[wallet,facts.vault])&&wire.signatures.length===1&&wire.signatures[0].publicKey===wallet);
 // Preserve the authenticated instruction shape across revalidation. A
 // later ATA deposit can lower actual rent without changing this ceiling.
 const createDestination=Boolean(facts.tokenProgram&&Transaction.from(wire.raw).instructions.some(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
 const at={commitment:'finalized',minContextSlot:facts.slot},token=await tokenCost(connection,facts,at,createDestination);
 const instructions=await tradeLevelInstructions(connection,funded,createDestination);
 const approved=verifyWalletPaidClaim({signedTransaction:request.transactionBase64,instructions,wallet,authority:facts.vault});
 assert(Buffer.from(approved.serializeMessage()).equals(wire.message));
 const [valid,fee,rent,balance]=await Promise.all([connection.isBlockhashValid(approved.recentBlockhash,at),
  finalizedMessageFee(connection,approved.compileMessage(),at.minContextSlot),connection.getMinimumBalanceForRentExemption(0,'finalized'),connection.getBalanceAndContext(new PublicKey(wallet),at)]);
 for(const read of [valid,fee,balance])assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=facts.slot);
 assert(valid.value===true&&Number.isSafeInteger(fee.value)&&fee.value>0&&Number.isSafeInteger(rent)&&rent>0&&Number.isSafeInteger(balance.value)&&balance.value>=fee.value+rent+token.rent);
 return {family:'reward',phase:'trade-referral',minimumSlot:Math.max(token.slot,valid.context.slot,fee.context.slot,balance.context.slot),source:{tradeReferral:facts},
  economicAliases:[{kind:'app-trade-referral-level-v1',quoteId:facts.quoteId,signature:facts.signature,level}],
  quote:{feePayer:wallet,networkFeeLamports:String(fee.value),walletRentLamports:String(token.rent),maximumWalletDebitLamports:String(fee.value+token.rent),maximumAuthorityDebitLamports:'0'},
  policy:{kind:'trade-referral-claim-v1',vault:facts.vault,minimumVaultLamports:String(rent),resourceMode:'exclusive'}};
}
export async function verifyTradeClaimTerminal({context,descriptor}){
 const {generation,store,connection,policy}=context,{request,original}=descriptor;
 const {facts}=await fundedTradeLevel({generation,store,quoteId:request.sources[0].quoteId,level:request.adapter.input.level,wallet:request.receivingWallets[0]});
 assert(same(facts,descriptor.quote.nativeSource.tradeReferral)&&same(request,tradeClaimRequest(generation,facts,request.transactionBase64)));
 const tx=await connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const meta=tx.meta,keys=tx.transaction.message.staticAccountKeys.map(String),amount=BigInt(facts.amountRaw),fee=BigInt(meta.fee);
 assert(meta.err===null&&tx.slot>facts.slot&&keys[0]===facts.wallet&&keys[1]===facts.vault);
 const maximumRent=BigInt(descriptor.quote.quote.walletRentLamports),native=facts.tokenProgram?0n:amount;
 assert.equal(String(meta.fee),descriptor.quote.quote.networkFeeLamports);
 const {destination,rent}=facts.tokenProgram?verifyTokenMovement(meta,keys,facts,amount,maximumRent):{destination:-1,rent:0n};
 if(!facts.tokenProgram)assert(maximumRent===0n&&!(meta.preTokenBalances||[]).length&&!(meta.postTokenBalances||[]).length);
 for(const [i,before] of meta.preBalances.entries())assert.equal(BigInt(meta.postBalances[i])-BigInt(before),
  i===0?native-fee-rent:i===1?-native:i===destination?rent:0n,'Native referral payout net amount differs.');
 const bank=await verifyDevnetGenerationNativeContext({policy,connection:requireDevnetGenerationAdmission(generation).context.connection,minContextSlot:tx.slot});
 return {outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:bank.slot,accountContextSlot:bank.slot,actualAuthorityDebitLamports:'0',
  actualWalletDebitLamports:String(fee+rent),actualCustodyPayerDebits:[{payer:facts.vault,lamports:String(native)}],
  nativeEvidence:{kind:'trade-referral-claim-v1',sourceHash:facts.sourceHash,level:facts.level,recipient:facts.wallet,quoteMint:facts.quoteMint,quoteDecimals:facts.quoteDecimals,amountRaw:facts.amountRaw,balanceDeltaVerified:true}};
}
