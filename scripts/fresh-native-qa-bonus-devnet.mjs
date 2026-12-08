// Run in the deployed Devnet app environment. Preview uses real chain evidence
// and historical prices, with private in-memory index checkpoints. --apply
// requires the exact reviewed hash; production services own all durable sends.
import assert from 'node:assert/strict';
import {readFile,open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Connection,Transaction,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import pg from 'pg';
import {createPostgresStore} from '../server/postgres-store.mjs';
import {createLedgerRepository} from '../server/postgres/ledger.mjs';
import {pgPoolConfig} from '../server/db-config.mjs';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {rewardLedgerPath} from '../server/reward-ledger-path.mjs';
import {loadServerEnvironment} from '../server/environment.mjs';
import {createFeeRouterService} from '../server/fee-router-service.mjs';
import {createDailyBonusService} from '../server/daily-bonus-service.mjs';
import {createDailyBonusUsdEvidenceIndex} from '../server/daily-bonus-usd-index.mjs';
import {createHeliusBonusPriceReader} from '../server/daily-bonus-helius-price.mjs';
import {bonusSchedule,bonusWindow,bonusWindowKey} from '../server/daily-bonus-schedule.mjs';
import {buildDailyBonusSnapshot,dailyBonusManifest} from '../server/daily-bonus.mjs';
import {THREE_LEVEL_REFERRAL_SCORING,bonusReferralUpline} from '../server/daily-bonus-referrals.mjs';
import {bonusQuoteAsset} from '../server/daily-bonus-usd-score.mjs';
import {bonusUsdMicros} from '../server/daily-bonus-helius-price.mjs';
import {assertBonusSnapshot} from '../server/daily-bonus-reconciliation.mjs';
import {DAILY_BONUS_POLICY} from '../config/daily-bonus.js';
import {createAutomaticPayoutVerifier} from '../server/x-auto-payouts.mjs';
import {dailyPaymentCandidates,dailyPaymentHistory} from '../server/daily-bonus-payment-history.mjs';
import {guardRpcFinancialResponse} from '../server/rpc-financial-integers.mjs';
import {createAutomaticRewardChain} from '../server/automatic-reward-chain.mjs';
import {createFreshQaBonusSignerGuard,withFreshQaBonusRun,FRESH_BONUS_BUDGET,freshQaBonusMap,freshQaBonusAttempts} from './devnet-e2e/fresh-qa-bonus-guards.mjs';
import {createQaBonusLockRetryStore} from './devnet-e2e/fresh-qa-bonus-lock-retry.mjs';

const positive=value=>/^[1-9]\d*$/.test(String(value));
export function createFreshQaBonusReadOnlyStore(pool){
  // The normal store initializes schema on first read. A preview must perform
  // only the existing repository's repeatable-read READ ONLY queries.
  const repository=createLedgerRepository({pool,ensureReady:async()=>{}});
  return{read:()=>repository.read(),close:()=>pool.end(),update:async()=>{throw Error('QA preview store is read-only.');}};
}
export function createFreshQaBonusJournaledConnection({connection,rewardStore,context,hash,authorizeWire,validateAttempt}){
  assert.equal(typeof authorizeWire,'function','A bounded pre-sign message authorization is required.');
  assert.equal(typeof validateAttempt,'function','Saved signed attempts require independent message validation.');
  const wrapped=Object.create(connection),blocks=new Map();
  const attempts=async()=>freshQaBonusAttempts(await rewardStore.read(),context,hash).map(([key,row])=>{
    validateAttempt(key,row);return[key,row];
  });
  const reconcile=async()=>{
    for(const[key,row]of await attempts()){
      const status=(await connection.getSignatureStatus(row.signature,{searchTransactionHistory:true}))?.value;
      assert(status?.confirmationStatus==='finalized'&&Number.isSafeInteger(status.slot)&&status.slot>0,
        'A signed bonus outcome is uncertain; reconcile its exact signature before another send.');
      assert(status.err===null||(typeof status.err==='object'&&status.err!==null&&!Array.isArray(status.err)),
        'A signed bonus outcome has no valid chain error status.');
      if(row.status!=='signed')assert.equal(row.status,status.err?'failed-finalized':'finalized','Saved finalized outcome differs from chain proof.');
      await rewardStore.transaction(ledger=>{
        const saved=freshQaBonusMap(ledger,'freshQaBonusTransactions')[key];assert.deepEqual(saved,row);
        saved.status=status.err?'failed-finalized':'finalized';saved.finalizedSlot=status.slot;
      });
    }
  };
  wrapped.getLatestBlockhash=async(...args)=>{
    const latest=await connection.getLatestBlockhash(...args);blocks.set(latest.blockhash,latest.lastValidBlockHeight);return latest;
  };
  wrapped.sendRawTransaction=async(wire,options)=>{
    await reconcile();
    const costs=authorizeWire(wire);
    const tx=VersionedTransaction.deserialize(wire),signature=bs58.encode(tx.signatures[0]),blockhash=tx.message.recentBlockhash;
    const lastValidBlockHeight=blocks.get(blockhash);
    assert(tx.signatures[0]?.some(byte=>byte!==0)&&Number.isSafeInteger(lastValidBlockHeight)&&lastValidBlockHeight>0,
      'Only a signed transaction with a recorded blockhash lifetime may broadcast.');
    const transactionBase64=Buffer.from(wire).toString('base64'),key=`${context.source}:${signature}`;
    assert(Transaction.from(wire).verifySignatures(),'Only a valid cryptographically signed reviewed transaction may broadcast.');
    const attempt={source:context.source,mint:context.mint,day:context.day,hash,
      signature,transactionBase64,blockhash,lastValidBlockHeight,...costs,status:'signed',signedAt:new Date().toISOString()};
    freshQaBonusAttempts({freshQaBonusTransactions:{[key]:attempt}},context,hash);validateAttempt(key,attempt);
    await rewardStore.transaction(ledger=>{
      freshQaBonusMap(ledger,'freshQaBonusTransactions',{create:true});const saved=ledger.freshQaBonusTransactions[key];
      const existing=freshQaBonusAttempts(ledger,context,hash);existing.forEach(([id,row])=>validateAttempt(id,row));
      assert(!existing.some(([other,row])=>other!==key
        &&!['finalized','failed-finalized'].includes(row.status)),'Another signed source attempt must reconcile before broadcast.');
      if(saved){assert.equal(saved.transactionBase64,transactionBase64);assert.equal(saved.hash,hash);}
      else ledger.freshQaBonusTransactions[key]=attempt;
    });
    const returned=await connection.sendRawTransaction(wire,options);assert.equal(returned,signature);return returned;
  };
  return{connection:wrapped,reconcile,attempts};
}

export function createFreshQaBonusChain(options){
  // This one-source acceptance run never reclaims any historical receipt.
  // Keep the production engine; omit only its optional cleanup capability.
  const{cleanupReceipts,...chain}=createAutomaticRewardChain(options);return chain;
}
export function freshQaBonusContext({before,state,ledger,mint,source,day,tradeSignature,programId,approvedHash,now,expectedHash}){
  assert.equal(before.cluster,'devnet');assert.equal(before.mint,mint);
  assert.equal(before.programId,programId);assert.equal(before.approvedHash,approvedHash);
  assert(Number.isSafeInteger(before.slot)&&before.slot>0&&/^[a-f0-9]{64}$/.test(approvedHash));
  const launch=state.launches?.[mint],collection=state.collections?.[source],settlement=state.v3Settlements?.[source];
  assert(launch?.onchainVerified===true&&launch.cluster==='devnet'&&launch.pumpFeeRoute?.scope==='per-mint-v3'
    &&launch.pumpFeeRoute.verified===true&&launch.pumpFeeRoute.programId===programId);
  assert(!before.state?.collections?.[source],'The selected source already existed at baseline.');
  assert(collection?.signature===source&&collection.mint===mint&&collection.cluster==='devnet'
    &&collection.programId===programId&&collection.scope==='per-mint-v3'&&collection.status==='collected'
    &&collection.onchainVerified===true&&collection.attribution==='mint-verified'
    &&Number.isSafeInteger(collection.collectedLamports)&&collection.collectedLamports>0
    &&Number.isSafeInteger(collection.slot)&&collection.slot>before.slot,'A fresh positive native collection is required.');
  assert(settlement?.status==='finalized'&&settlement.cluster==='devnet'&&settlement.mint===mint
    &&settlement.collectionSignature===source&&settlement.settlementSignature
    &&Number.isSafeInteger(settlement.blockTime)&&settlement.blockTime>0,'A matching finalized settlement time is required.');
  const expectedParents=bonusReferralUpline(before.expectedReferralUpline,before.expectedTrader);
  assert(expectedParents.length===3&&expectedParents.every(Boolean),'Require three independently recorded frozen ancestors.');
  assert.deepEqual(settlement.referralUpline,expectedParents,'Fresh settlement differs from the recorded three-level graph.');
  assert(typeof tradeSignature==='string'&&tradeSignature.length>0,'The distinct actual window trade signature is required.');
  assert(!Object.values(before.state?.appTradeReferralReceipts||{}).some(row=>row.signature===tradeSignature),
    'The selected app fee receipt already existed at baseline.');
  const schedule=bonusSchedule({cluster:'devnet',env:{FUNDED_DEVNET_QA_MINIMUMS_ENABLED:'true',
    FUNDED_DEVNET_QA_ALL_MINTS:'false',FUNDED_DEVNET_QA_BONUS_PERIOD_SECONDS:'300',FUNDED_DEVNET_QA_BONUS_MINTS:mint}});
  const start=Math.floor(settlement.blockTime/300)*300;
  assert.equal(day,bonusWindowKey(start,schedule),'Select the exact five-minute settlement window and mint cohort.');
  bonusWindow(day,now);
  const funded=state.v3CommunityFunding?.[source];
  assert(funded?.status==='finalized'&&funded.cluster==='devnet'&&funded.mint===mint
    &&funded.collectionSignature===source&&funded.balanceDeltaVerified===true&&funded.signature
    &&positive(funded.amount)&&funded.amount===settlement.allocationPlan?.protocol?.communityLamports,
    'Exact positive finalized community funding is required.');
  const assigned=ledger.dailyBonusAssignments?.[source],prior=ledger.dailyBonusSnapshots?.[day];
  if(assigned)assert(expectedHash&&assigned===expectedHash&&prior?.snapshot?.hash===expectedHash
    &&prior.snapshot.sources?.length===1&&prior.snapshot.sources[0].collectionSignature===source,
    'The source was already assigned to another snapshot.');
  return{cluster:'devnet',mint,source,day,schedule,settlement,funded,expectedParents,expectedTrader:before.expectedTrader,tradeSignature};
}

export function assertExactFreshBonusSnapshot(snapshot,context,expectedHash){
  assertBonusSnapshot(snapshot);assert.equal(snapshot.day,context.day);
  assert.equal(context.cluster,'devnet');assert(snapshot.cluster===undefined||snapshot.cluster===context.cluster,'Snapshot belongs to another network.');
  const start=Math.floor(context.settlement.blockTime/300)*300;
  assert.equal(snapshot.start,start);assert.equal(snapshot.end,start+300);
  assert.equal(snapshot.policy.periodSeconds,300);assert.equal(snapshot.policy.qa,true);
  assert.equal(snapshot.eligibilityBasis,'settlement-time-v1');
  assert.equal(snapshot.policy.referralScoring,THREE_LEVEL_REFERRAL_SCORING);
  assert.equal(snapshot.policy.scoringBasis,'common-usd-v2');
  assert.equal(snapshot.sources.length,1,'Refuse extra or missing sources; never hide historical evidence.');
  const source=snapshot.sources[0];
  assert.equal(source.collectionSignature,context.source);assert.equal(source.mint,context.mint);
  assert.equal(source.settlementSignature,context.settlement.settlementSignature);
  assert.equal(source.amountLamports,context.funded.amount);
  const collected=snapshot.evidence.collections.find(row=>row.signature===context.source);
  assert(collected,'The selected source must remain in genuine ranking evidence.');
  assert.equal(collected.creator,context.expectedTrader);assert.deepEqual(collected.referralUpline,context.expectedParents);
  const fresh=snapshot.evidence.referralTrades.filter(row=>row.signature===context.tradeSignature);
  assert.equal(fresh.length,1,'Require the distinct actual app fee receipt in this natural window.');
  assert.equal(fresh[0].mint,context.mint);assert.equal(fresh[0].trader,context.expectedTrader);
  assert.deepEqual(fresh[0].referralUpline,context.expectedParents);
  // Independently sum every genuine fee across all covered mints, including
  // competing parents. No source/mint projection may alter the ranking.
  const scores=new Map();
  for(const[kind,rows]of [['collection',snapshot.evidence.collections],['app',snapshot.evidence.referralTrades]])for(const row of rows){
    const at=kind==='collection'?row.settlementBlockTime:row.blockTime;
    assert(row.finalized===true&&Number.isSafeInteger(at)&&at>=snapshot.start&&at<snapshot.end);
    const asset=bonusQuoteAsset(row.quoteMint,context.cluster);
    assert.equal(row.quoteAsset,asset.asset);assert.equal(row.quoteDecimals,asset.decimals);
    assert.equal(row.amountRaw,kind==='collection'?row.amountLamports:row.feeRaw,'Scoring must use every full verified fee.');
    const score=bonusUsdMicros({asset:asset.asset,amountRaw:row.amountRaw,decimals:asset.decimals,tradeTime:at,
      priceEvidence:row.priceEvidence,cluster:context.cluster});assert.equal(row.scoreUsdMicros,score);
    for(const parent of bonusReferralUpline(row.referralUpline,kind==='collection'?row.creator:row.trader))if(parent)
      scores.set(parent,(scores.get(parent)||0n)+BigInt(score));
  }
  const top=[...scores].filter(([,score])=>score>0n).sort(([a,x],[b,y])=>x===y?(a<b?-1:a>b?1:0):x>y?-1:1).slice(0,3);
  assert.deepEqual([...top.map(([wallet])=>wallet)].sort(),[...context.expectedParents].sort(),
    'The intended three ancestors must genuinely occupy all global top ranks.');
  assert.deepEqual(snapshot.rankings.referrals.map(row=>[row.wallet,row.scoreUsdMicros]),top.map(([wallet,score])=>[wallet,String(score)]));
  const manifest=dailyBonusManifest(snapshot,source);
  assert(manifest?.leaves?.length>0&&manifest.leaves.length<=32,'Require positive bounded real recipient allocations.');
  assert(BigInt(manifest.totalAmount)>0n&&BigInt(manifest.totalAmount)<=BigInt(source.amountLamports));
  if(expectedHash)assert.equal(snapshot.hash,expectedHash,'Evidence changed after review; no payout was authorized.');
  return manifest;
}

export async function reviewFreshQaBonus({connection,store,rewardStore,readPrice,now=()=>Math.floor(Date.now()/1000),...input}){
  const[state,ledger]=await Promise.all([store.read(),rewardStore.read()]);
  const context=freshQaBonusContext({...input,state,ledger,now:now()});
  // The production evidence index checkpoints through transaction(). Preview
  // checkpoints stay private; an unexpected app-store write is rejected.
  const draft=structuredClone(ledger),previewLedger={read:async()=>structuredClone(draft),transaction:async change=>change(draft)};
  const readonlyStore={read:()=>store.read(),update:async()=>{throw Error('Preview cannot mutate the app store.');}};
  const readEvidence=createDailyBonusUsdEvidenceIndex({rewardStore:previewLedger,store:readonlyStore,readPrice});
  const evidence=await readEvidence({connection,state,programId:input.programId,cluster:'devnet',day:context.day,now:now(),
    qaMints:context.schedule.mints,eligibilityBasis:'settlement-time-v1',referralScoring:THREE_LEVEL_REFERRAL_SCORING});
  assert(evidence.complete===true,'Finalized historical evidence is incomplete; no snapshot may be paid.');
  const snapshot=buildDailyBonusSnapshot({day:context.day,...evidence,cluster:'devnet',programId:input.programId,now:now(),
    eligibilityBasis:'settlement-time-v1',scoringBasis:'common-usd-v2',referralScoring:THREE_LEVEL_REFERRAL_SCORING,
    traderEligibility:DAILY_BONUS_POLICY.traderEligibility});
  const manifest=assertExactFreshBonusSnapshot(snapshot,context,input.expectedHash);
  const verifier=createAutomaticPayoutVerifier({connection,programId:input.programId,approvedHash:input.approvedHash,
    authority:state.launches[input.mint].pumpFeeRoute.initialAuthority});
  const fundingProof=await verifier.verifyAutomaticPayout({kind:'community',mint:input.mint,source:input.source,
    recipient:context.funded.recipient,signature:context.funded.signature},{state,rewardState:ledger});
  return{context,snapshot,manifest,fundingProof};
}

export async function applyReviewedFreshQaBonus({review,connection,store,rewardStore,readPrice,authority,programId,approvedHash,before,expectedHash,now=()=>Math.floor(Date.now()/1000)}){
  assert(/^[a-f0-9]{64}$/.test(expectedHash||''),'Applying requires the exact reviewed snapshot hash.');
  const[state,ledger]=await Promise.all([store.read(),rewardStore.read()]);
  const context=freshQaBonusContext({before,state,ledger,mint:review.context.mint,source:review.context.source,
    day:review.context.day,tradeSignature:review.context.tradeSignature,programId,approvedHash,now:now(),expectedHash});
  assertExactFreshBonusSnapshot(review.snapshot,context,expectedHash);
  assert.equal(authority?.publicKey?.toBase58(),state.launches[context.mint].pumpFeeRoute.initialAuthority);
  return withFreshQaBonusRun({rewardStore,context,hash:expectedHash},async()=>{
  let journal;
  const guarded=createFreshQaBonusSignerGuard({authority,connection,rewardStore,context,programId,snapshot:review.snapshot,manifest:review.manifest,
    beforeSign:()=>journal.reconcile()});
  authority=guarded.authority;
  journal=createFreshQaBonusJournaledConnection({connection,rewardStore,context,hash:expectedHash,authorizeWire:guarded.authorizeWire,validateAttempt:guarded.validateAttempt});
  await journal.reconcile();
  connection=journal.connection;
  const readUsdEvidence=createDailyBonusUsdEvidenceIndex({rewardStore,store,readPrice});
  const service=createDailyBonusService({store,rewardStore,connection,programId,authority,cluster:'devnet',now,
    expectedProgramDataSha256:approvedHash,payoutEnabled:true,schedule:context.schedule,
    scoringBasis:'common-usd-v2',eligibilityBasis:'settlement-time-v1',readUsdEvidence,chainFactory:createFreshQaBonusChain});
  const captured=await service.capture(context.day);
  assertExactFreshBonusSnapshot(captured.snapshot,context,expectedHash);
  await service.execute(context.day);
  await journal.reconcile();
  const paid=(await rewardStore.read()).dailyBonusSnapshots?.[context.day];
  assertExactFreshBonusSnapshot(paid?.snapshot,context,expectedHash);
  assert.equal(paid.payouts?.[context.source]?.status,'paid','The actual recipients are not all paid.');
  const selection=dailyPaymentCandidates({dailyBonusSnapshots:{[context.day]:paid}},'devnet');
  const receipts=await dailyPaymentHistory({connection,state:await store.read(),selection,cluster:'devnet'});
  assert.equal(receipts.unavailable,0);assert.equal(receipts.rows.length,review.manifest.leaves.length);
  assert(receipts.rows.every(row=>Number.isSafeInteger(row.slot)&&row.slot>before.slot),
    'Fresh bonus payments must finalize after the baseline.');
  return{day:context.day,hash:expectedHash,source:context.source,status:'paid',receipts,
    journal:(await journal.attempts()).map(([,row])=>({signature:row.signature,status:row.status,finalizedSlot:row.finalizedSlot}))};
  });
}

async function main(args){
  const options={};for(let i=0;i<args.length;i++){
    if(args[i]==='--apply'){options.apply=true;continue;}
    assert(['--mint','--source','--day','--trade-signature','--baseline','--expected-hash','--output'].includes(args[i])&&args[i+1]&&!args[i+1].startsWith('--'),'Invalid fresh QA bonus argument.');
    options[args[i].slice(2)]=args[++i];
  }
  for(const key of ['mint','source','day','trade-signature','baseline','output'])assert(options[key],`--${key} is required.`);
  if(options.apply)assert(/^[a-f0-9]{64}$/.test(options['expected-hash']||''));
  if(options.apply)loadServerEnvironment();assert.equal(process.env.SOLANA_CLUSTER,'devnet');
  const before=JSON.parse(await readFile(options.baseline,'utf8'));
  const configured=async name=>process.env[`${name}_FILE`]?(await readFile(process.env[`${name}_FILE`],'utf8')).trim():process.env[name];
  const databaseUrl=await configured('DATABASE_URL');
  const store=options.apply?createPostgresStore(databaseUrl):createFreshQaBonusReadOnlyStore(new pg.Pool(pgPoolConfig(databaseUrl)));
  const ledgerPath=rewardLedgerPath(),baseRewardStore=createAutomaticRewardStore(ledgerPath);
  const rewardStore=options.apply?createQaBonusLockRetryStore(baseRewardStore,{path:ledgerPath}):baseRewardStore;
  const deadline=AbortSignal.timeout(300000),connection=new Connection(await configured('SOLANA_RPC_URL'),{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(url,init)=>guardRpcFinancialResponse(fetch,url,{...init,signal:AbortSignal.any([deadline,AbortSignal.timeout(20000)])})});
  const readPrice=createHeliusBonusPriceReader({rpcUrl:await configured('FUNDED_HELIUS_MAINNET_RPC_URL')});
  const file=await open(options.output,'wx',0o600);
  const save=async report=>{await file.truncate(0);await file.write(JSON.stringify(report,null,2)+'\n',0,'utf8');await file.sync();};
  try{
    const programId=process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,approvedHash=process.env.FUNDED_V3_PROGRAM_DATA_SHA256;
    const review=await reviewFreshQaBonus({connection,store,rewardStore,readPrice,before,mint:options.mint,source:options.source,day:options.day,
      tradeSignature:options['trade-signature'],programId,approvedHash,expectedHash:options['expected-hash']});
    const report={mode:options.apply?'apply-reviewed':'read-only-preview',checkedAt:new Date().toISOString(),
      mint:options.mint,source:options.source,day:review.context.day,hash:review.snapshot.hash,
      snapshot:review.snapshot,manifest:review.manifest,fundingProof:review.fundingProof,
      authorityBudget:FRESH_BONUS_BUDGET,
      transactionsSigned:options.apply?null:0,transactionsSubmitted:options.apply?null:0};
    await save(report);
    if(options.apply){
      const authority=createFeeRouterService({store,solanaCluster:'devnet',solanaRpcUrl:await configured('SOLANA_RPC_URL'),env:process.env}).v3AuthorityKeypair();
      assert(authority,'The existing production authority signer is required.');
      const result=await applyReviewedFreshQaBonus({review,connection,store,rewardStore,readPrice,authority,programId,approvedHash,before,
        expectedHash:options['expected-hash']});
      await save({...report,result,transactionsSigned:result.journal.length,transactionsSubmitted:result.journal.length});
    }
    console.log(JSON.stringify({mode:report.mode,mint:options.mint,source:options.source,day:report.day,hash:report.hash,output:resolve(options.output)}));
  }finally{await file.close();await store.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({status:'refused-or-reconcile',
    reason:String(error.message).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300)}));process.exitCode=1;});
