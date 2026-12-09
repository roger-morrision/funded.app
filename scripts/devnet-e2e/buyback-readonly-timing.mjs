// Standalone read-only timing/cost audit. No signer construction, route invocation,
// journal update, RPC transport, price request or source creation is permitted.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {buybackProbeStore,buybackProbeConnection,configured,readBuybackSource,checkBuybackUnsigned} from './buyback-worker-runtime.mjs';
import {buybackHash,messageTemplateHash,BUYBACK_QA_MINTS} from './buyback-worker-acceptance.mjs';
import {PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
import {pgPoolConfig} from '../../server/db-config.mjs';
import {parseSignerKeys} from '../../server/remote-signer.mjs';
import {verifyV3PumpCollection} from '../../server/v3-collection-proof.mjs';
import {rewardLedgerPath} from '../../server/reward-ledger-path.mjs';
import {verifyV3LaunchRouterReadiness} from '../../server/v3-launch-readiness.mjs';
import {loadFinalizedV3Settlement} from '../../server/v3-settlement-proof.mjs';
import {quoteV3Buyback} from '../../server/v3-buyback-quote.mjs';
import {buildV3BuybackInstruction,v3BuybackId} from '../../server/v3-buyback-instruction.mjs';
import {prepareV3BuybackTransaction} from '../../server/v3-buyback-transaction.mjs';
import {v3BuybackFeeSetup} from '../../server/v3-buyback-setup.mjs';
import {isCurveBuy} from '../../server/v3-buyback-curve.mjs';
import {estimateBuybackComputeBudget} from '../../server/buyback-compute-budget.mjs';
import {v3BuybackSourceSpent,v3BuybackNextOrder} from '../../server/v3-buyback-orders.mjs';
import {buildMintCreatorFeeCollectionInstructions} from '../../server/pump-fee-collection.mjs';
import {buildV3AutoPolicySettlement,v3SettlementSolCredit} from '../../server/v3-policy-builders.mjs';
import {deriveMintRouterV3,deriveMintVaultsV3} from '../../mint-router-v3.js';

const MINT=BUYBACK_QA_MINTS[0];
const FINANCIAL_BUCKETS=['collections','v3Settlements','v3CommunityFunding','v3CreatorRewardFunding','v3HolderRewardFunding','v3CreatorWalletPayout','v3ReferralPayouts','v3OperationsPayout','v3XClaims','v3BuybackOrders','communityExecutions'];
export function validateTimingInput({build,source,funder,keeper,qaArtifact},env=process.env){
 assert(/^[a-f0-9]{40}$/.test(build||''),'An exact reviewed build is required.');
 assert.equal(env.SOLANA_CLUSTER,'devnet');assert.equal(env.FUNDED_BUILD_ID,build,'Deployed build differs from the review.');
 assert.equal(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,PROGRAM_ID);assert.equal(env.FUNDED_V3_PROGRAM_DATA_SHA256,PROGRAM_DATA_SHA256);
 assert(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(source||''),'An exact spent QA collection signature is required.');
 assert.equal(new PublicKey(funder).toBase58(),funder,'An exact public QA funder is required.');
 assert.equal(new PublicKey(keeper).toBase58(),keeper,'An explicit reviewed public keeper is required.');
 assert(typeof qaArtifact==='string'&&qaArtifact.length>0,'Existing genuine QA provenance artifact required.');
 return{build,source,funder,keeper,qaArtifact,mint:MINT};
}
export async function verifyReviewedKeeperWitness({connection,keeper,source,mint,expectedLamports,publicSignerKeys='',claimId}){
 const pinned=new PublicKey(keeper);assert.equal(pinned.toBase58(),keeper);
 const configured=parseSignerKeys(publicSignerKeys).get('keeper'),mentionsKeeper=String(publicSignerKeys).split(',').some(part=>part.split('=')[0].trim()==='keeper');
 assert(!mentionsKeeper||configured,'Invalid configured public keeper role.');
 if(configured)assert(configured.equals(pinned),'Reviewed keeper conflicts with configured public keeper role.');
 const [transaction,statuses]=await Promise.all([connection.getTransaction(source,{commitment:'finalized',maxSupportedTransactionVersion:1}),
  connection.getSignatureStatuses([source],{searchTransactionHistory:true})]);
 const status=statuses.value?.[0];assert(transaction?.meta?.err===null&&status?.err===null&&status.confirmationStatus==='finalized'&&status.slot===transaction.slot,'Exact finalized source transaction is required.');
 const message=transaction.transaction.message,keys=message.staticAccountKeys||message.accountKeys,signatures=transaction.transaction.signatures;
 assert.equal(String(keys?.[0]),keeper,'Reviewed keeper differs from finalized source payer.');
 assert.equal(signatures?.[0],source,'Finalized source signature differs from its requested identity.');
 assert(Number.isSafeInteger(message.header.numRequiredSignatures)&&message.header.numRequiredSignatures>0&&signatures.length===message.header.numRequiredSignatures);
 for(let i=0;i<signatures.length;i++)assert(nacl.sign.detached.verify(message.serialize(),bs58.decode(signatures[i]),new PublicKey(keys[i]).toBytes()),'Finalized source signature is not authentic.');
 const proof=await verifyV3PumpCollection({transaction,signature:source,programId:PROGRAM_ID,mint,expectedLamports});
 assert(proof&&proof.signature===source&&proof.mint===mint,'Finalized source does not prove the reviewed program/mint collection.');
 if(claimId)assert.equal(proof.claimId.toString('hex'),claimId);
 return{keeper,sourceSignature:source,slot:transaction.slot,programId:PROGRAM_ID,mint,configuredPublicRole:!!configured,
  basis:configured?'configured-public-role-and-finalized-source-witness':'operator-pinned-with-finalized-source-witness'};
}
export async function captureUnsignedTimingCheck(check,simulation=()=>null){
 try{return{...await check(),status:'passed-historical-template',simulation:simulation(),freshSourceReadiness:false};}
 catch(error){return{status:'failed',reason:String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,400),simulation:simulation(),freshSourceReadiness:false};}
}
export async function measureAuditStage(stage,operation,{emit,stages,now=Date.now,monotonic=()=>performance.now()}){
 const at=monotonic(),startedAt=new Date(now()).toISOString();emit({type:'stage-start',stage,startedAt});
 try{return await operation();}finally{const row={stage,startedAt,checkedAt:new Date(now()).toISOString(),elapsedMs:Math.round(monotonic()-at)};stages.push(row);emit({type:'stage-end',...row});}
}
export async function runBuybackReadOnlyTiming(input,{emit=value=>console.log(JSON.stringify(value))}={}){
 const {build,source,funder,mint,keeper:reviewedKeeper,qaArtifact}=validateTimingInput(input),started=performance.now(),stages=[];
 const timed=(stage,operation)=>measureAuditStage(stage,operation,{emit,stages});
 let store;
 try{
  const qaBytes=await readFile(qaArtifact),qa=JSON.parse(qaBytes);
  assert(qa.accepted===true&&qa.mint===mint&&qa.scope==='one-fresh-native-collection-holder-operations-community-buyback','An existing genuine QA provenance artifact is required.');
  const connection=await timed('rpc-genesis',()=>buybackProbeConnection());
  for(const method of ['sendRawTransaction','sendTransaction','requestAirdrop'])connection[method]=async()=>{throw Error('Read-only timing audit prohibits physical transport.');};
  store=await buybackProbeStore();
  const context=input.costOnly?await timed('historical-template-journal-read',async()=>{
   const state=await store.read();return{state,launch:state.launches?.[mint],collection:state.collections?.[source],settled:state.v3Settlements?.[source]};
  }):await timed('readBuybackSource',()=>readBuybackSource({store,connection,mint,source}));
  const {state,launch,collection,settled}=context,authority=launch.pumpFeeRoute.initialAuthority;
  assert(launch.cluster==='devnet'&&launch.onchainVerified&&launch.pumpFeeRoute.programId===PROGRAM_ID&&collection.mint===mint&&collection.onchainVerified&&settled.mint===mint&&settled.status==='finalized');
  const allocated=BigInt(settled.allocationPlan.protocol.buybackLamports),spent=v3BuybackSourceSpent(state,source,PROGRAM_ID);
  assert(allocated>0n&&spent>=allocated,'Only a genuine already-spent QA source may be used for timing.');
  const next=v3BuybackNextOrder(state,source);assert(!next.row?.signature);
  const keeperWitness=await timed('reviewed-keeper-source-witness',()=>verifyReviewedKeeperWitness({connection,keeper:reviewedKeeper,source,mint,
   expectedLamports:collection.collectedLamports,claimId:collection.claimId,publicSignerKeys:process.env.FUNDED_SIGNER_KEYS}));
  const keeper=new PublicKey(keeperWitness.keeper);
  let buyback=null,quotedSummary={};
  if(!input.costOnly){
  const readinessInput={connection,programId:PROGRAM_ID,expectedProgramDataSha256:PROGRAM_DATA_SHA256,mint,
   creatorWallet:launch.creatorWallet,initialAuthority:authority,split:launch.pumpFeeRoute.protocolSplit};
  assert((await timed('readiness-component-repeat',()=>verifyV3LaunchRouterReadiness(readinessInput))).ready);
  const settlementInput={connection,signature:settled.settlementSignature,programId:PROGRAM_ID,mint,authority,
   creator:launch.creatorWallet,claimId:Buffer.from(collection.claimId,'hex'),expectedLamports:collection.collectedLamports,
   split:launch.pumpFeeRoute.protocolSplit,includePosition:settled.allocationPlan?.allocationVersion===2};
  assert(await timed('settlement-component-repeat',()=>loadFinalizedV3Settlement(settlementInput)));
  const priceSigner=String(process.env.FUNDED_DEVNET_BUYBACK_PRICE_SIGNER||'');new PublicKey(priceSigner);
  const quote=await timed('buyback-current-quote',()=>quoteV3Buyback({connection,vault:deriveMintVaultsV3(PROGRAM_ID,mint)[6],programId:PROGRAM_ID,
   cluster:'devnet',budgetLamports:'100000',curveEnabled:process.env.FUNDED_V3_CURVE_BUYBACK_ENABLED==='true'}));
  const built=buildV3BuybackInstruction({programId:PROGRAM_ID,sourceMint:mint,authority,creator:launch.creatorWallet,priceSigner:new PublicKey(priceSigner),
   buybackId:v3BuybackId([source],next.round),agencyPolicy:launch.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined,...quote});
  const transaction=await timed('buyback-unsigned-build',async()=>{
   const [lookup,latest]=await Promise.all([connection.getAddressLookupTable(new PublicKey(process.env.FUNDED_V3_BUYBACK_LOOKUP_TABLE),{commitment:'finalized'}),connection.getLatestBlockhash('finalized')]);assert(lookup.value);
   const setupInstructions=v3BuybackFeeSetup({pumpBuyInstruction:quote.pumpBuyInstruction,authority,curveCreatorVaultRentLamports:quote.curveCreatorVaultRentLamports||'0'});
   const args={instruction:built.instruction,authority,blockhash:latest.blockhash,lookupTable:lookup.value,setupInstructions};let wire=prepareV3BuybackTransaction(args);
   if(process.env.FUNDED_V3_BUYBACK_DYNAMIC_FEES==='true')wire=prepareV3BuybackTransaction({...args,...await estimateBuybackComputeBudget(connection,VersionedTransaction.deserialize(Buffer.from(wire,'base64')),
    {maxPriorityLamports:Number(process.env.FUNDED_V3_BUYBACK_MAX_PRIORITY_LAMPORTS||10000)})});
   return VersionedTransaction.deserialize(Buffer.from(wire,'base64'));
  });
  const spec={version:1,cluster:'devnet',programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,mint,source,settlementSignature:settled.settlementSignature,
   authority,priceSigner,orderKey:next.key,round:next.round,buybackId:v3BuybackId([source],next.round).toString('hex'),venue:isCurveBuy(quote.pumpBuyInstruction)?'curve':'amm',messageTemplateHash:messageTemplateHash(transaction.message),
   qaProvenance:{mint,accepted:true,artifactSha256:buybackHash(qaBytes)},maximumAuthorityDebitLamports:'5000000',maximumVaultDebitLamports:'100000',
   minimumAuthorityLamports:'3000000000',quote:{maxTotalDebit:quote.maxTotalDebit,minBaseAmountOut:quote.minBaseAmountOut},unsignedTransactionBase64:Buffer.from(transaction.serialize()).toString('base64'),
   preparedAt:new Date().toISOString(),deadlineAt:new Date(Date.now()+285000).toISOString()};
  // This historical allocation is already exhausted. Retain a real simulation
  // failure and continue independent cost/liability reads; never soften the
  // financial guard used by the fresh-source prepare/signing path.
  const actualSimulate=connection.simulateTransaction.bind(connection);let simulation=null;
  connection.simulateTransaction=async(...args)=>{const result=await actualSimulate(...args);simulation={error:result.value?.err??null,
   logs:result.value?.logs?.slice(-12),simulatedAuthorityLamports:result.value?.accounts?.[0]?.lamports??null};return result;};
  try{buyback=await timed('buyback-unsigned-fee-simulation',()=>captureUnsignedTimingCheck(()=>checkBuybackUnsigned(connection,spec,transaction),()=>simulation));}
  finally{connection.simulateTransaction=actualSimulate;}
  quotedSummary={venue:spec.venue,maxTotalDebit:quote.maxTotalDebit,minBaseAmountOut:quote.minBaseAmountOut};
  }
  const collectionCost=await timed('fresh-collection-cost-guard',async()=>{
   const current=await buildMintCreatorFeeCollectionInstructions({connection,router:deriveMintRouterV3(PROGRAM_ID,mint).address,keeper});
   const latest=await connection.getLatestBlockhash('finalized'),tx=new Transaction({feePayer:keeper,recentBlockhash:latest.blockhash}).add(...current.instructions);
   const [before,fee]=await Promise.all([connection.getBalance(keeper,'finalized'),connection.getFeeForMessage(tx.compileMessage(),'finalized')]);
   const sim=await connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()),{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',accounts:{encoding:'base64',addresses:[String(keeper)]}});
   const after=sim.value.accounts?.[0]?.lamports;assert(Number.isSafeInteger(before)&&Number.isSafeInteger(fee.value));
   return{keeper:String(keeper),feeLamports:String(fee.value),simulationError:sim.value.err,payerAfterLamports:Number.isSafeInteger(after)?String(after):null,
    payerDebitLamports:Number.isSafeInteger(after)?String(BigInt(before)-BigInt(after)):null,instructionCount:current.instructions.length,
    capSatisfied:sim.value.err===null&&fee.value===5000&&Number.isSafeInteger(after)&&before-after===5000};
  });
  const settlementCost=await timed('fresh-settlement-cost-guard',async()=>{
   const instruction=buildV3AutoPolicySettlement({programId:PROGRAM_ID,mint,split:launch.pumpFeeRoute.protocolSplit,authority,creator:launch.creatorWallet,
    claimId:Buffer.from(collection.claimId,'hex'),expectedLamports:BigInt(collection.collectedLamports),solCredit:await v3SettlementSolCredit({connection,programId:PROGRAM_ID,mint,split:launch.pumpFeeRoute.protocolSplit})}).instruction;
   const latest=await connection.getLatestBlockhash('finalized'),tx=new Transaction({feePayer:new PublicKey(authority),recentBlockhash:latest.blockhash}).add(instruction);
   const [fee,rent0,rent152,balance]=await Promise.all([connection.getFeeForMessage(tx.compileMessage(),'finalized'),connection.getMinimumBalanceForRentExemption(0,'finalized'),
    connection.getMinimumBalanceForRentExemption(152,'finalized'),connection.getBalance(new PublicKey(authority),'finalized')]);
   assert([fee.value,rent0,rent152,balance].every(n=>Number.isSafeInteger(n)&&n>=0));
   const maximum=8n*BigInt(rent0)+BigInt(rent152)+BigInt(fee.value);
   return{authority,templateOnly:true,historicalClaimNotSimulatedAsFresh:true,feeLamports:String(fee.value),allEightVaultTopupMaximumLamports:String(8n*BigInt(rent0)),
    claimRentLamports:String(rent152),authorityMaximumLamports:String(maximum),authorityBalanceLamports:String(balance),capSatisfied:maximum<=5000000n&&BigInt(balance)-maximum>=3000000000n};
  });
  const audit=await timed('fresh-balance-liability-guard',async()=>{
   const client=new pg.Client({...pgPoolConfig(await configured('DATABASE_URL')),statement_timeout:6000});await client.connect();let pending;
   try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');pending=(await client.query("SELECT bucket,entity_key,payload->>'status' AS status,payload->>'signature' AS signature,payload->>'settlementSignature' AS settlement_signature FROM state_entities WHERE bucket=ANY($1::text[]) AND left(entity_key,2)<>'__' AND COALESCE(payload->>'status','') NOT IN ('collected','no-fees','finalized','complete','paid','expired','failed','failed-finalized') AND (payload ? 'signature' OR payload ? 'settlementSignature')",[FINANCIAL_BUCKETS])).rows;await client.query('COMMIT');}
   finally{await client.end();}
   const ledger=JSON.parse(await readFile(rewardLedgerPath(),'utf8')),rewardPending=[];
   for(const [id,schedule]of Object.entries(ledger.schedules||{}))for(const [key,row]of Object.entries(schedule.payoutAttempts||{}))if(row.signature&&!['verified','finalized','failed-finalized','expired-unlanded'].includes(row.state))rewardPending.push({schedule:id,key,state:row.state,signature:row.signature});
   const [authorityBalance,keeperBalance,funderBalance]=await Promise.all([connection.getBalance(new PublicKey(authority),'finalized'),connection.getBalance(keeper,'finalized'),connection.getBalance(new PublicKey(funder),'finalized')]);
   assert([authorityBalance,keeperBalance,funderBalance].every(n=>Number.isSafeInteger(n)&&n>=0));
   return{mint,funder,authority,keeper:String(keeper),checkedAt:new Date().toISOString(),pendingFinancialRows:pending,rewardPending,liabilitiesMeasured:true,liabilitiesClear:pending.length===0&&rewardPending.length===0,
    authorityPendingLamports:pending.length===0&&rewardPending.length===0?'0':null,authorityBalanceLamports:String(authorityBalance),keeperBalanceLamports:String(keeperBalance),funderBalanceLamports:String(funderBalance),
    authorityFloorLamports:'3000000000',buyEnvelopeLamports:'120000000',authorityReserveSatisfied:authorityBalance>=3000000000,funderBuyEnvelopeSatisfied:funderBalance>=120000000};
  });
  const ms=name=>stages.find(row=>row.stage===name)?.elapsedMs||0;
  const costGuardMs=ms('fresh-collection-cost-guard')+ms('fresh-settlement-cost-guard')+ms('fresh-balance-liability-guard');
  const quoteCycleMs=ms('buyback-current-quote')+ms('buyback-unsigned-build')+ms('buyback-unsigned-fee-simulation');
  const measuredFloor=2*ms('readBuybackSource')+2*quoteCycleMs+2*ms('buyback-unsigned-fee-simulation')+3*costGuardMs;
  const result={type:'result',readOnly:true,costOnly:input.costOnly===true,freshSourceReadiness:false,build,mint,funder,sourceTemplate:source,sourceSpentLamports:String(spent),sourceAllocatedLamports:String(allocated),authority,keeper:String(keeper),keeperIdentityBasis:keeperWitness.basis,keeperWitness,
   checkedAt:new Date().toISOString(),elapsedMs:Math.round(performance.now()-started),stages,buyback:buyback?{...buyback,...quotedSummary}:null,collection:collectionCost,settlement:settlementCost,audit,
   windowEstimate:input.costOnly?null:{watchdogMs:285000,signingReserveMs:30000,measuredWorkEstimateMs:measuredFloor,remainingForUnmeasuredStagesMs:255000-measuredFloor,
    formula:'2 source proofs + 2 quote/build/preflight cycles + 2 additional authority unsigned checks + 3 fresh operation cost guards',
    unmeasured:['buy/referral receipt finality','collection/reconciliation finality','settlement finality','price signer network','two authority signatures','durable report/IPC','timeout-recovery'],
    qualification:'Measured work estimate only; repeats are conservative independent reads. No throughput guarantee, new-source proof or watchdog authorization.'},
   transactionsSigned:0,transactionsSubmitted:0,ledgerWrites:0};emit(result);return result;
 }finally{await store?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const timer=setTimeout(()=>{console.error('Read-only timing audit exceeded its240s bound.');process.exit(1);},240000);timer.unref();
 try{const {values}=parseArgs({options:{build:{type:'string'},source:{type:'string'},funder:{type:'string'},keeper:{type:'string'},'qa-artifact':{type:'string'},'cost-only':{type:'boolean'}}});await runBuybackReadOnlyTiming({...values,qaArtifact:values['qa-artifact'],costOnly:values['cost-only']});}
 catch(error){console.error(String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,400));process.exitCode=1;}finally{clearTimeout(timer);}
}
