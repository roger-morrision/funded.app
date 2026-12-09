// Offline workload only. Real scheduler admission, SDK signing, bitmap journal
// and durable store; the account bank and every finalized RPC fact are synthetic.
import assert from 'node:assert/strict';
import {mkdir,open,readFile,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {AUTOMATIC_REWARDS} from '../../automatic-rewards.js';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {createRewardScheduler,holderUsdEligibility} from '../../server/reward-scheduler.mjs';
import {rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {bitmapPaid,rewardBitmap} from '../../server/reward-rent.mjs';
import {bitmapPayoutFixture} from '../../tests/readiness/reward-bitmap-fixture.mjs';

const {values}=parseArgs({options:{count:{type:'string',default:'1000'},asset:{type:'string'},
 directory:{type:'string'},'require-cgroup':{type:'boolean'}}});
const count=Number(values.count),asset=values.asset==='USDC'?'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU':'SOL';
assert(['SOL','USDC'].includes(values.asset),'Use --asset SOL|USDC.');
assert(/^\d+$/.test(values.count)&&Number.isSafeInteger(count)&&count>=2&&count<=AUTOMATIC_REWARDS.maxEligibleHolders);
assert(values.directory,'An explicit isolated --directory is required.');
const directory=resolve(values.directory);await mkdir(directory,{recursive:false});
const persist=async(name,value)=>{const file=await open(join(directory,name),'wx');
 try{await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}};
const cgroup=async()=>{const result={};for(const key of ['memory.max','memory.swap.max','memory.peak','memory.events','cpu.max','cpu.stat']){
 try{result[key]=(await readFile('/sys/fs/cgroup/'+key,'utf8')).trim();}catch(error){if(error.code!=='ENOENT')throw error;result[key]=null;}}
 return result;};
const beforeCgroup=await cgroup();
if(values['require-cgroup']){assert.equal(process.platform,'linux');assert.equal(beforeCgroup['memory.max'],'536870912');
 assert.equal(beforeCgroup['memory.swap.max'],'0');assert.equal(beforeCgroup['cpu.max'],'75000 100000');}
const started=performance.now(),f=bitmapPayoutFixture({asset,count}),path=join(directory,'ledger.json');
const store=createAutomaticRewardStore(path),start=194400,cutoff=start+3600,now=cutoff+1;
const accounts=f.plan.manifest.leaves.map(leaf=>({account:leaf.recipient,wallet:leaf.recipient,balance:'100'}));
const quote={tokenPriceUsd:1,decimals:0,solUsd:1000000,quoteMint:asset,quoteUsd:1,quoteDecimals:6,
 observedAt:new Date().toISOString(),source:'offline-synthetic-price'};
const overLimit=[...accounts,{account:'offline-extra-account',wallet:'offline-extra-wallet',balance:'100'}];
if(count===AUTOMATIC_REWARDS.maxEligibleHolders)assert.throws(()=>holderUsdEligibility(quote,overLimit),/distribution limit/);
const scheduler=createRewardScheduler({store,chain:f.chain(),indexer:{},cluster:'devnet',captureSnapshots:false,
 quoteReader:async()=>({...quote,observedAt:new Date().toISOString()})});
await scheduler.register({mint:String(f.mint),asset,eligibilityPolicy:'usd-20-hourly-v1',activatedAt:start,
 firstPeriodStart:start,periodSeconds:3600,sampleIntervalSeconds:300,payoutDelaySeconds:0,
 ...(asset!=='SOL'?{quoteMint:asset}:{})});
// This funding assertion is a fixture input, never a live financial receipt.
await scheduler.recordFundedPool({id:'offline-scale-funding',mint:String(f.mint),asset,
 amount:asset==='SOL'?'10000000':'1000000000',fundedAt:start+1,
 fundingSignature:'offline-synthetic-funding-not-a-chain-signature',balanceDeltaVerified:true});
await store.transaction(state=>{state.holderSnapshots[String(f.mint)]=Array.from({length:12},(_,index)=>({
 at:start+index*300,slot:f.slot,finalized:true,accounts}));});
const admitted=await scheduler.prepare(now);
assert.equal(admitted.length,1,'Production admission did not prepare the cohort.');
const plan=admitted[0];assert.equal(plan.manifest.leaves.length,count);assert.equal(plan.eligibility.eligibleCount,count);
assert.equal(plan.status,'prepared');
// Model only the actual admitted cycle in the synthetic account bank. The
// scheduler's immutable manifest is retained without inserting a pre-made plan.
const prior=f.rows.get(String(f.cycle)),bytes=prior.data;
f.rows.delete(String(f.cycle));
f.cycle=rewardAddresses({programId:f.program,authority:f.original,mint:f.mint,cycleId:plan.manifest.cycleId}).cycle;
Buffer.from(plan.manifest.cycleId,'hex').copy(bytes,40);Buffer.from(plan.manifest.root,'hex').copy(bytes,72);
bytes.writeBigUInt64LE(BigInt(plan.manifest.totalAmount),136);bytes.writeBigUInt64LE(0n,144);
bytes.writeBigInt64LE(BigInt(plan.cutoffAt),152);bytes.writeBigInt64LE(BigInt(plan.payoutAt),160);
bytes[172]=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),f.vault.toBuffer(),Buffer.from(plan.manifest.cycleId,'hex')],f.program)[1];
f.rows.set(String(f.cycle),prior);f.rows.get(String(f.reserve)).data.writeBigUInt64LE(BigInt(plan.manifest.totalAmount)+41n,72);
f.rows.get(String(f.vault)).lamports=Number(BigInt(plan.manifest.totalAmount))+5000;
if(asset!=='SOL')f.tokens.set(String(f.vaultToken),BigInt(plan.manifest.totalAmount)+700n);
f.plan=plan;
await store.transaction(state=>{Object.assign(state.schedules[plan.id],{cycle:String(f.cycle),receiptMode:'bitmap'});});
await persist('admission.json',{scope:'offline-production-holder-admission',count,cap:AUTOMATIC_REWARDS.maxEligibleHolders,
 eligibleCount:plan.eligibility.eligibleCount,overCapRejected:count===1000,manifest:plan.manifest});
let largestWire=0,passes=0,paid=0;const perPass=[],send=f.connection.sendRawTransaction.bind(f.connection);
f.connection.sendRawTransaction=async(wire,...args)=>{
 const saved=(await createAutomaticRewardStore(path).read()).schedules[plan.id];
 assert(Object.values(saved.bitmapPayoutAttempts||{}).some(row=>row.state==='prepared'&&row.transactionBase64===Buffer.from(wire).toString('base64')),
  'Signed wire was not durable before broadcast.');largestWire=Math.max(largestWire,wire.length);return send(wire,...args);
};
while(paid<count){const result=await scheduler.execute(now);passes++;assert(result.submitted>0&&result.submitted<=32);
 paid+=result.submitted;perPass.push(result.submitted);assert(passes<=Math.ceil(count/32));
 process.stderr.write(JSON.stringify({scope:'synthetic-bitmap-scale-progress',asset:values.asset,count,passes,paid,
 elapsedMs:performance.now()-started,peakRssKiB:process.resourceUsage().maxRSS})+'\n');}
const row=(await createAutomaticRewardStore(path).read()).schedules[plan.id],attempts=Object.values(row.bitmapPayoutAttempts);
assert.equal(row.status,'paid');assert.equal(Object.keys(row.payments).length,count);
assert.equal(attempts.length,f.sends);assert.equal(f.signingCalls,f.sends);assert(largestWire<=1200);
const indexes=attempts.flatMap(attempt=>attempt.leaves.map(leaf=>leaf.index));
assert.equal(indexes.length,count);assert.equal(new Set(indexes).size,count);
assert(attempts.every(attempt=>attempt.state==='verified'&&Object.keys(attempt.proofs).length===attempt.leaves.length));
for(const leaf of row.manifest.leaves){assert(bitmapPaid(rewardBitmap(f.rows.get(String(f.cycle))),leaf.index));
 const payment=row.payments[leaf.recipient];assert.equal(payment.amountReceived,leaf.amount);assert.equal(payment.payoutTransactionVerified,true);}
assert.equal(bytes.readBigUInt64LE(144),BigInt(row.manifest.totalAmount));
assert.equal(f.rows.get(String(f.reserve)).data.readBigUInt64LE(72),41n);
const before={sends:f.sends,signs:f.signingCalls,blockhashes:f.latestCalls,payments:JSON.stringify(row.payments)};
assert.equal((await scheduler.execute(now)).submitted,0);
assert.deepEqual({sends:f.sends,signs:f.signingCalls,blockhashes:f.latestCalls,payments:JSON.stringify((await store.read()).schedules[plan.id].payments)},before);
const report={scope:'offline-admitted-default-bitmap-worker-real-journal-synthetic-bank',asset:values.asset,count,
 admission:{actualPrepare:true,policy:plan.eligibility.policy,eligibleCount:plan.eligibility.eligibleCount,cap:AUTOMATIC_REWARDS.maxEligibleHolders,overCapRejected:count===1000},
 passes,perPass,paid,syntheticSignedTransactions:f.sends,largestWireBytes:largestWire,
 manifestSha256:createHash('sha256').update(JSON.stringify(row.manifest)).digest('hex'),ledgerBytes:(await stat(path)).size,
 elapsedMs:performance.now()-started,resource:{node:process.version,platform:process.platform,peakRssKiB:process.resourceUsage().maxRSS,
 constrainedMemoryBytes:process.constrainedMemory(),beforeCgroup,afterCgroup:await cgroup()},
 duplicatePass:{submitted:0,signs:0,broadcasts:0,freshBlockhashes:0},networkCalls:0,onChainTransactions:0,
 limits:'All accounts, funding, prices, finality and balance facts are synthetic. Real production admission/default scheduler/chain signatures/journal/fsync store. No HTTP/background-service or live financial-throughput certification.'};
await persist('report.json',report);process.stdout.write(JSON.stringify(report,null,2)+'\n');
