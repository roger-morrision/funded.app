import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';import pg from 'pg';
import {Connection,PublicKey,TransactionInstruction,VersionedTransaction} from '@solana/web3.js';
import {createLedgerRepository} from '../../server/postgres/ledger.mjs';import {createPostgresStore} from '../../server/postgres-store.mjs';
import {pgPoolConfig} from '../../server/db-config.mjs';import {guardRpcFinancialResponse} from '../../server/rpc-financial-integers.mjs';
import {verifyV3LaunchRouterReadiness} from '../../server/v3-launch-readiness.mjs';import {loadFinalizedV3Settlement} from '../../server/v3-settlement-proof.mjs';
import {v3AllocationPlan} from '../../server/v3-allocation-plan.mjs';import {quoteV3Buyback} from '../../server/v3-buyback-quote.mjs';
import {buildV3BuybackInstruction,v3BuybackId} from '../../server/v3-buyback-instruction.mjs';
import {prepareV3BuybackTransaction} from '../../server/v3-buyback-transaction.mjs';import {v3BuybackFeeSetup} from '../../server/v3-buyback-setup.mjs';
import {estimateBuybackComputeBudget} from '../../server/buyback-compute-budget.mjs';import {isCurveBuy} from '../../server/v3-buyback-curve.mjs';
import {deriveMintVaultsV3} from '../../mint-router-v3.js';import {loadFinalizedV3Buyback} from '../../server/v3-buyback-proof.mjs';
import {remainingBuybackDailyBudget,buybackExecutionPolicy} from '../../server/v3-buyback-execution-policy.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';import {PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
import {buybackHash,eligibleQaBuybackSources,requireBuybackProbe,requireBuybackWire,messageTemplateHash,BUYBACK_QA_MINTS} from './buyback-worker-acceptance.mjs';
export const configured=async name=>process.env[name+'_FILE']?(await readFile(process.env[name+'_FILE'],'utf8')).trim():process.env[name];
export async function buybackProbeStore({write=false}={}){
 assert.equal(process.env.SOLANA_CLUSTER,'devnet');const url=await configured('DATABASE_URL');
 if(write)return createPostgresStore(url);
 const pool=new pg.Pool({...pgPoolConfig(url),max:1,statement_timeout:6000});
 return{...createLedgerRepository({pool,ensureReady:async()=>{}}),update:async()=>{throw Error('Buyback prepare is read-only.');},close:()=>pool.end()};
}
export async function buybackProbeConnection(){
 assert.equal(process.env.SOLANA_CLUSTER,'devnet');
 const connection=new Connection(await configured('SOLANA_RPC_URL'),{commitment:'finalized',disableRetryOnRateLimit:true,
  fetch:(url,init)=>guardRpcFinancialResponse(fetch,url,{...init,signal:AbortSignal.timeout(20000)})});
 assert.equal(await connection.getGenesisHash(),SOLANA_GENESIS.devnet);return connection;
}
export async function readBuybackSource({store,connection,mint,source}){
 const state=await store.read(),launch=state.launches?.[mint],collection=state.collections?.[source],settled=state.v3Settlements?.[source];
 if(Object.hasOwn(state,'v3BuybackOrders'))assert(state.v3BuybackOrders&&typeof state.v3BuybackOrders==='object'&&!Array.isArray(state.v3BuybackOrders));
 assert(launch?.cluster==='devnet'&&launch.onchainVerified&&collection?.status==='collected'&&collection.onchainVerified&&collection.mint===mint
  &&collection.cluster==='devnet'&&settled?.status==='finalized'&&settled.mint===mint&&settled.collectionSignature===source);
 assert.equal(launch.pumpFeeRoute.programId,PROGRAM_ID);
 const readiness=await verifyV3LaunchRouterReadiness({connection,programId:PROGRAM_ID,expectedProgramDataSha256:PROGRAM_DATA_SHA256,mint,
  creatorWallet:launch.creatorWallet,initialAuthority:launch.pumpFeeRoute.initialAuthority,split:launch.pumpFeeRoute.protocolSplit});assert(readiness.ready,'Production buyback readiness is unavailable.');
 const proof=await loadFinalizedV3Settlement({connection,signature:settled.settlementSignature,programId:PROGRAM_ID,mint,
  authority:launch.pumpFeeRoute.initialAuthority,creator:launch.creatorWallet,claimId:Buffer.from(collection.claimId,'hex'),expectedLamports:collection.collectedLamports,
  split:launch.pumpFeeRoute.protocolSplit,includePosition:settled.allocationPlan?.allocationVersion===2});assert(proof);
 const allocation=v3AllocationPlan({launch,settlement:{...proof,programId:PROGRAM_ID,collectionSignature:source,settlementSignature:settled.settlementSignature}});
 assert(isDeepStrictEqual(allocation,settled.allocationPlan));return{state,launch,collection,settled};
}
export async function checkBuybackUnsigned(connection,spec,transaction,{lifetime=spec.signingLifetime}={}){
 requireBuybackProbe(spec);assert.equal(messageTemplateHash(transaction.message),spec.messageTemplateHash,'A changed quote requires a new public plan review.');
 const commitment=lifetime?'confirmed':'finalized',context=lifetime?{commitment,minContextSlot:lifetime.minContextSlot}:commitment;
 const authority=new PublicKey(spec.authority),balanceRead=connection.getBalance(authority,context);let feeFailure,feeFailed=false;
 const feeRead=Promise.resolve(connection.getFeeForMessage(transaction.message,commitment)).then(fee=>{
  try{if(lifetime)assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=lifetime.minContextSlot,'Buyback fee response is behind its signing lifetime.');
   assert(Number.isSafeInteger(fee?.value)&&fee.value>0&&BigInt(fee.value)<=BigInt(spec.maximumAuthorityDebitLamports));return fee;
  }catch(error){feeFailed=true;feeFailure=error;throw error;}
 },error=>{feeFailed=true;feeFailure=error;throw error;});
 // Preserve balance-before-simulation; an unrelated slow fee must not delay it.
 const simulationRead=Promise.resolve(balanceRead).then(async balance=>{
  assert(Number.isSafeInteger(balance));if(feeFailed)throw feeFailure;
  const sim=await connection.simulateTransaction(transaction,{sigVerify:false,replaceRecentBlockhash:!lifetime,commitment:'confirmed',...(lifetime?{minContextSlot:lifetime.minContextSlot}:{}),accounts:{encoding:'base64',addresses:[spec.authority]}});return{balance,sim};
 });
 const [fee,{balance,sim}]=await Promise.all([feeRead,simulationRead]);
 if(lifetime)assert(Number.isSafeInteger(sim?.context?.slot)&&sim.context.slot>=lifetime.minContextSlot,'Buyback simulation is behind its signing lifetime.');
 const after=sim.value?.accounts?.[0]?.lamports;assert(sim.value?.err===null&&Number.isSafeInteger(after)&&after<=balance
  &&BigInt(balance-after)<=BigInt(spec.maximumAuthorityDebitLamports)&&BigInt(after)>=3000000000n,'Unsigned buyback exceeds its exact authority cap or reserve.');
 return{feeLamports:String(fee.value),simulatedAuthorityDebitLamports:String(balance-after),authorityBalanceLamports:String(balance)};
}
export async function prepareBuybackProbe({store,connection,mint,source,qaArtifact,deadlineAt,maximumAuthorityDebitLamports='5000000',maximumVaultDebitLamports='100000'}){
 assert(Number.isFinite(Date.parse(deadlineAt))&&Date.parse(deadlineAt)>Date.now()&&Date.parse(deadlineAt)-Date.now()<=300000,'Use the root watchdog deadline; no pause is performed by this harness.');
 const bytes=await readFile(qaArtifact),qa=JSON.parse(bytes);
 assert(BUYBACK_QA_MINTS.includes(mint)&&((qa.accepted===true&&qa.mint===mint&&qa.scope==='one-fresh-native-collection-holder-operations-community-buyback')
  ||(mint===BUYBACK_QA_MINTS[1]&&qa.readOnly===true&&qa.rows?.some(row=>row.mint===mint&&row.program===PROGRAM_ID&&row.reservedTokens===30000000&&row.windowDays===30))),
 'A root-approved QA mint and its exact public provenance artifact are required.');
 const context=await readBuybackSource({store,connection,mint,source}),candidate=eligibleQaBuybackSources({state:context.state,qaMints:[mint],programId:PROGRAM_ID}).find(r=>r.source===source);
 assert(candidate,'No genuine new unspent QA allocation is eligible; a completed burn cannot exercise a new crash.');
 const authority=context.launch.pumpFeeRoute.initialAuthority,priceSigner=String(process.env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER||'');
 const env={...process.env,FUNDED_V3_BUYBACK_MAX_ORDER_LAMPORTS:maximumVaultDebitLamports},daily=remainingBuybackDailyBudget(context.state,PROGRAM_ID,buybackExecutionPolicy(env));
 const maximum=[BigInt(candidate.remainingLamports),BigInt(maximumVaultDebitLamports),daily].reduce((a,b)=>a<b?a:b);assert(maximum>=10000n);
 const vault=deriveMintVaultsV3(PROGRAM_ID,mint)[6],quote=await quoteV3Buyback({connection,vault,programId:PROGRAM_ID,cluster:'devnet',budgetLamports:String(maximum),curveEnabled:env.FUNDED_V3_CURVE_BUYBACK_ENABLED==='true'});
 const built=buildV3BuybackInstruction({programId:PROGRAM_ID,sourceMint:mint,authority,creator:context.launch.creatorWallet,priceSigner:new PublicKey(priceSigner),
  buybackId:v3BuybackId([source],candidate.round),agencyPolicy:context.launch.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined,...quote});
 const lookup=await connection.getAddressLookupTable(new PublicKey(env.FUNDED_V3_BUYBACK_LOOKUP_TABLE),{commitment:'finalized'});assert(lookup.value);
 const latest=await connection.getLatestBlockhash('finalized'),setupInstructions=v3BuybackFeeSetup({pumpBuyInstruction:quote.pumpBuyInstruction,authority,curveCreatorVaultRentLamports:quote.curveCreatorVaultRentLamports||'0'});
 const transactionInput={instruction:built.instruction,authority,blockhash:latest.blockhash,lookupTable:lookup.value,setupInstructions};
 let template=prepareV3BuybackTransaction(transactionInput);
 if(env.FUNDED_V3_BUYBACK_DYNAMIC_FEES==='true')template=prepareV3BuybackTransaction({...transactionInput,...await estimateBuybackComputeBudget(connection,VersionedTransaction.deserialize(Buffer.from(template,'base64')),
  {maxPriorityLamports:Number(env.FUNDED_V3_BUYBACK_MAX_PRIORITY_LAMPORTS||10000)})});
 const transaction=VersionedTransaction.deserialize(Buffer.from(template,'base64'));
 const spec={version:1,cluster:'devnet',programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,mint,source,settlementSignature:context.settled.settlementSignature,authority,priceSigner,
  orderKey:candidate.orderKey,round:candidate.round,buybackId:v3BuybackId([source],candidate.round).toString('hex'),venue:isCurveBuy(quote.pumpBuyInstruction)?'curve':'amm',
  messageTemplateHash:messageTemplateHash(transaction.message),qaProvenance:{mint,accepted:true,artifactSha256:buybackHash(bytes)},maximumAuthorityDebitLamports,maximumVaultDebitLamports,
  unsignedTransactionBase64:template,receiptAddress:String(built.receipt),vault:String(built.vault),fundedMint:String(built.boughtMint),pool:String(built.pool),
  minimumAuthorityLamports:'3000000000',quote:{maxTotalDebit:quote.maxTotalDebit,minBaseAmountOut:quote.minBaseAmountOut},preparedAt:new Date().toISOString(),deadlineAt,
  limits:'One source, original wire, accepted-send child crash only. No post-migration claim unless venue is actually amm. No owner/public coin spending.'};
 spec.preflight=await checkBuybackUnsigned(connection,spec,transaction);return requireBuybackProbe(spec);
}
export async function proveOriginalBuyback({connection,store,spec}){
 const {launch}=await readBuybackSource({store,connection,mint:spec.mint,source:spec.source}),state=await store.read(),row=state.v3BuybackOrders?.[spec.orderKey],wire=requireBuybackWire(row,spec);
 const pumpBuyInstruction=new TransactionInstruction({programId:new PublicKey(row.pumpProgram),data:Buffer.from(row.pumpData,'base64'),keys:row.pumpKeys.map(k=>({...k,pubkey:new PublicKey(k.pubkey)}))});
 const proof=await loadFinalizedV3Buyback({connection,signature:row.signature,programId:spec.programId,sourceMint:spec.mint,creator:launch.creatorWallet,
  initialAuthority:launch.pumpFeeRoute.initialAuthority,authority:spec.authority,priceSigner:row.priceSigner,baseTokenProgram:row.baseTokenProgram,buybackId:Buffer.from(row.buybackId,'hex'),
  spendableQuoteIn:row.spendableQuoteIn,minBaseAmountOut:row.minBaseAmountOut,maxTotalDebit:row.maxTotalDebit,pumpBuyInstruction,curveCreatorVaultRentLamports:row.curveCreatorVaultRentLamports,split:launch.pumpFeeRoute.protocolSplit});
 assert(proof?.finalized&&proof.balanceDeltaVerified&&proof.vaultDebitVerified&&proof.burnInstructionVerified&&proof.signature===row.signature
  &&proof.receipt===row.receiptAddress&&BigInt(proof.burnedBaseUnits)>0n&&BigInt(proof.spentLamports)>0n&&BigInt(proof.spentLamports)<=BigInt(spec.maximumVaultDebitLamports));
 const tx=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});assert(tx?.meta?.err===null&&Buffer.from(tx.transaction.message.serialize()).equals(wire.transaction.message.serialize()));
 assert([...tx.meta.preBalances,...tx.meta.postBalances].every(n=>Number.isSafeInteger(n)&&n>=0));const debit=BigInt(tx.meta.preBalances[0])-BigInt(tx.meta.postBalances[0]);
 assert(debit>=0n&&debit<=BigInt(spec.maximumAuthorityDebitLamports)&&await connection.getBalance(new PublicKey(spec.authority),'finalized')>=3000000000);
 return{...proof,...{wireHash:wire.wireHash,messageHash:wire.messageHash,authorityDebitLamports:String(debit)}};
}
