// Real Devnet production scheduler crash acceptance. Preparation is chain-read-
// only. --live requires the exact retained public plan and its approved digest.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile,realpath,open} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,SystemProgram} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,unpackMint} from '@solana/spl-token';
import {buildRewardManifest} from '../../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from '../../server/automatic-reward-chain.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {DEVNET_USDC,sha256,quoteProbeBudget,attemptIdentity,setupInstructionRent,SETUP_ACCOUNT_BYTES,bitmapProbe,probePayoutMaximumDebit,bitmapProbeAttempt} from './reward-worker-acceptance.mjs';
import {probeConnection,probeChain,probeAuthority,loadProbe,oneProbeRow,enforceFeeAndReserve,verifyProbeBitmapPayout,readBitmapProbeRecipients} from './reward-worker-runtime.mjs';

const {values}=parseArgs({options:{prepare:{type:'boolean'},live:{type:'boolean'},recover:{type:'boolean'},
  asset:{type:'string'},authority:{type:'string'},recipient:{type:'string'},directory:{type:'string'},
  plan:{type:'string'},digest:{type:'string'},bitmap:{type:'boolean'},recipient2:{type:'string'}}});
assert.equal([values.prepare,values.live,values.recover].filter(Boolean).length,1,'Choose exactly --prepare, --live or --recover.');
const redacted=error=>String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,500);
async function durableJson(path,value,exclusive=false){
  const file=await open(path,exclusive?'wx':'w');try{await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}
}
async function prepare(){
  assert(values.asset&&values.authority&&values.recipient&&values.directory,'Preparation requires --asset SOL|USDC --authority PUBLIC --recipient PUBLIC --directory BASE.');
  assert(!values.bitmap||values.recipient2,'Bitmap preparation requires the second approved public wallet via --recipient2.');
  const connection=await probeConnection(),runId=randomBytes(12).toString('hex'),now=Math.floor(Date.now()/1000);
  const asset=values.asset==='SOL'?'SOL':DEVNET_USDC;
  const spec={version:1,cluster:'devnet',runId,asset:values.asset,amount:values.asset==='SOL'?'1000000':values.bitmap?'2':'1',
    authority:values.authority,recipient:values.recipient,mint:String(Keypair.generate().publicKey),
    ...(values.bitmap?{executionMode:'default-bitmap-batch',recipients:[values.recipient,values.recipient2]}:{}),
    programId:process.env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,programDataSha256:process.env.FUNDED_V3_PROGRAM_DATA_SHA256,
    maximumAuthorityDebitLamports:values.asset==='SOL'?'12000000':'20000000',usdcMint:DEVNET_USDC,createdAt:now};
  if(bitmapProbe(spec))spec.recipientPreflight=await readBitmapProbeRecipients(connection,spec);
  spec.budget=await quoteProbeBudget(connection,spec);
  const chain=probeChain(connection,spec),ready=await chain.readiness();assert.equal(ready.constrainedPayouts,true,JSON.stringify(ready.reasons));
  const recipients=bitmapProbe(spec)?spec.recipients:[spec.recipient];
  const manifest=buildRewardManifest({cycleId:randomBytes(32).toString('hex'),asset,allocations:recipients.map(recipient=>({recipient,amount:String(BigInt(spec.amount)/BigInt(recipients.length))}))});
  const addresses=rewardAddresses({programId:spec.programId,authority:spec.authority,mint:spec.mint,cycleId:manifest.cycleId,
    ...(!bitmapProbe(spec)?{recipient:spec.recipient}:{})});
  Object.assign(spec,Object.fromEntries(Object.entries(addresses).map(([k,v])=>[k,String(v)])));
  spec.reserve=String(rewardReserveAddress({programId:spec.programId,vault:spec.vault,asset}));
  for(const key of ['vault','reserve','cycle',...(!bitmapProbe(spec)?['payment']:[])])assert.equal(await connection.getAccountInfo(new PublicKey(spec[key]),'finalized'),null,'Probe namespace already exists.');
  if(spec.asset==='USDC'){
    const mint=new PublicKey(DEVNET_USDC),info=await connection.getAccountInfo(mint,'finalized');
    assert(info?.owner.equals(TOKEN_PROGRAM_ID),'Actual classic Devnet USDC mint is unavailable.');
    assert.equal(unpackMint(mint,info,TOKEN_PROGRAM_ID).decimals,6);
    spec.sourceAta=String(getAssociatedTokenAddressSync(mint,new PublicKey(spec.authority)));
    const source=await connection.getTokenAccountBalance(new PublicKey(spec.sourceAta),'finalized');
    assert(BigInt(source.value.amount)>=BigInt(spec.amount),'Authority has no available actual Devnet USDC; no substitution or minting is allowed.');
    spec.usdcSourceBalanceUnits=source.value.amount;
  }else if(!bitmapProbe(spec)){
    const minimum=await connection.getMinimumBalanceForRentExemption(0,'finalized');
    assert(BigInt(spec.amount)>=BigInt(minimum),'Fresh SOL recipient would require more than approved payout.');
  }
  spec.plan={id:'reward-worker-crash:'+runId,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,kind:bitmapProbe(spec)?'holder':'creator',
    mint:spec.mint,asset,manifest,cutoffAt:now-2,payoutAt:now-1,periodStart:now-3,status:'prepared',payments:{}};
  await mkdir(resolve(values.directory),{recursive:true});const base=await realpath(resolve(values.directory));
  spec.directory=join(base,'funded-reward-worker-crash-'+runId);await mkdir(spec.directory);
  const path=join(spec.directory,'plan.json');await durableJson(path,spec,true);
  const digest=sha256(await readFile(path));
  console.log(JSON.stringify({scope:'read-only-chain-preflight-no-authority-access',plan:path,digest,spec,networkWrites:0,signingCalls:0}));
}
async function child(spec,mode){
  return new Promise((resolveChild,reject)=>{
    const env={...process.env};
    if(mode!=='crash')for(const name of Object.keys(env))if(/SECRET|PRIVATE_KEY|KEYPAIR|SIGNER/.test(name))delete env[name];
    const processChild=fork(fileURLToPath(new URL('./reward-worker-child.mjs',import.meta.url)),
      ['--plan',values.plan,'--digest',values.digest,'--mode',mode],{env,stdio:['ignore','ignore','pipe','ipc']});
    let result=null,stderr='',killed=false;
    processChild.stderr.on('data',data=>{if(stderr.length<4000)stderr+=data;});
    const timer=setTimeout(()=>{processChild.kill('SIGKILL');reject(Error('Isolated child timed out; original journal retained.'));},mode==='crash'?60000:180000);
    processChild.once('error',error=>{clearTimeout(timer);reject(error);});
    processChild.on('message',message=>{
      if(mode==='crash'&&message?.type==='submitted-before-worker-confirmation'){
        result=message;killed=processChild.kill('SIGKILL');
      }else if(message?.type==='completed')result=message;
    });
    processChild.once('exit',(code,signal)=>{
      clearTimeout(timer);
      if(mode==='crash'&&result&&killed&&signal==='SIGKILL')resolveChild({...result,workerKilledBeforeConfirmation:true});
      else if(mode!=='crash'&&code===0&&result)resolveChild(result);
      else reject(Error('Isolated '+mode+' child failed: '+redacted(stderr||signal||code)));
    });
  });
}
async function run(){
  assert(values.plan&&values.digest,'Live/recovery requires --plan PATH --digest RETAINED_SHA256.');
  const {spec,store}=await loadProbe(values.plan,values.digest),connection=await probeConnection();
  const reportPath=join(spec.directory,values.recover?'recovery-report.json':'report.json');
  const readAttempt=plan=>bitmapProbe(spec)?bitmapProbeAttempt(plan):plan.payoutAttempts?.[spec.recipient];
  const report={scope:bitmapProbe(spec)?'actual-devnet-production-default-scheduler-bitmap-batch':'actual-devnet-production-selected-scheduler-legacy-receipt-boundary',asset:spec.asset,
    planDigest:values.digest,planId:spec.plan.id,programId:spec.programId,programDataSha256:spec.programDataSha256,
    authority:spec.authority,mint:spec.mint,recipient:spec.recipient,recipients:bitmapProbe(spec)?spec.recipients:[spec.recipient],amount:spec.amount,status:'unverified',setup:[],signedSetupAttempts:[]};
  if(values.recover){
    const previous=JSON.parse(await readFile(join(spec.directory,'report.json'),'utf8'));
    assert.equal(previous.planDigest,values.digest,'Prior setup report belongs to a different public plan.');
    report.setup=previous.setup;report.crash=previous.crash;report.signedSetupAttempts=previous.signedSetupAttempts||[];
    assert.equal(report.setup?.length,4,'Partial setup cannot authorize a replacement; retain signatures and reconcile setup first.');
  }
  await durableJson(reportPath,report,true);
  try{
    if(values.live){
      assert(Date.now()/1000-spec.createdAt<300,'Preflight is older than five minutes; prepare a fresh isolated plan.');
      if(bitmapProbe(spec))await readBitmapProbeRecipients(connection,spec,{recheck:true});
      const quoted=await quoteProbeBudget(connection,spec);
      assert.equal(quoted.maximumAuthorityDebitLamports,spec.budget.maximumAuthorityDebitLamports,'Rent quote changed.');
      assert.equal(Object.keys((await store.read()).schedules).length,0,'Existing ledger may only be recovered.');
      const authority=probeAuthority(spec),chain=probeChain(connection,spec,authority);
      assert.equal((await chain.readiness()).constrainedPayouts,true);
      const rent=bytes=>spec.budget.rents.find(row=>row.bytes===bytes).lamports;
      const costs=new Map(Object.keys(SETUP_ACCOUNT_BYTES)
        .map(name=>[sha256('global:'+name).slice(0,16),setupInstructionRent(name,spec.budget)]));
      const send=connection.sendRawTransaction.bind(connection);let setupBudget=0,sends=0;
      connection.sendRawTransaction=async(wire,options)=>{
        const tx=Transaction.from(wire);let cost=spec.budget.maximumFeePerTransactionLamports;
        if(tx.instructions[0].programId.equals(SystemProgram.programId))assert.equal(spec.asset,'SOL','Unexpected funding asset.');
        if(tx.instructions.length===1&&tx.instructions[0].programId.equals(new PublicKey(spec.programId))){
          const rentCost=costs.get(tx.instructions[0].data.subarray(0,8).toString('hex'));assert(rentCost,'Unexpected setup instruction.');cost+=rentCost;
        }else if(spec.asset==='SOL'){assert.equal(tx.instructions.length,1);cost+=Number(spec.amount);}
        else {assert.equal(tx.instructions.length,2);cost+=rent(165);}
        assert(++sends<=4,'More than four setup transactions prohibited.');
        setupBudget+=cost;assert(setupBudget+probePayoutMaximumDebit(spec)<=Number(spec.maximumAuthorityDebitLamports));
        await enforceFeeAndReserve(connection,tx,spec,cost);
        assert(tx.verifySignatures()&&tx.signatures.length===1&&String(tx.feePayer)===spec.authority);
        const signed={state:'prepared',signature:bs58.encode(tx.signature),messageHash:sha256(tx.serializeMessage()),
          blockhash:tx.recentBlockhash,wireSha256:sha256(wire),transactionBase64:Buffer.from(wire).toString('base64')};
        report.signedSetupAttempts.push(signed);await durableJson(reportPath,report);
        const signature=await send(wire,options);assert.equal(signature,signed.signature);signed.state='submitted';
        report.setup.push({signature,maximumDebitLamports:cost,messageHash:signed.messageHash});
        await durableJson(reportPath,report);return signature;
      };
      const plan=structuredClone(spec.plan);await store.transaction(state=>{state.schedules[plan.id]=plan;});
      if(spec.asset==='SOL')await chain.fundSolVault({mint:spec.mint,amount:spec.amount});
      else await chain.fundTokenVault({mint:spec.mint,asset:DEVNET_USDC,amount:spec.amount,decimals:6});
      const receiptMode=bitmapProbe(spec)?'bitmap':'legacy';
      const cycle=await chain.ensureCycle(plan,{bitmap:bitmapProbe(spec)});assert.equal(cycle.address,spec.cycle);assert.equal(cycle.receiptMode,receiptMode);
      await store.transaction(state=>{Object.assign(state.schedules[plan.id],{cycle:cycle.address,receiptMode});});
      report.crash=await child(spec,'crash');assert.equal(report.crash.counters.confirmationCalls,0);assert.equal(report.crash.counters.broadcastCalls,1);
      assert.equal(report.crash.counters.injectedSubmissionTimeouts,1);assert.equal(report.crash.counters.blockedConfirmationPolls,1);
      const saved=await oneProbeRow(store,spec);assert.equal(readAttempt(saved).state,'prepared');
      for(const recipient of report.recipients)assert.notEqual(saved.payments[recipient]?.status,'paid');
      assert.deepEqual(attemptIdentity(readAttempt(saved)),{
        signature:report.crash.signature,messageHash:report.crash.messageHash,wireSha256:report.crash.wireSha256});
      await durableJson(reportPath,report);
    }else await oneProbeRow(store,spec);
    const beforeRecovery=await oneProbeRow(store,spec);
    if(readAttempt(beforeRecovery)?.state==='prepared')report.timeoutRecovery=await child(spec,'timeout-recovery');
    else assert(values.recover&&readAttempt(beforeRecovery)?.state==='verified','Original durable attempt is missing.');
    report.recovery=await child(spec,'recovery');report.duplicateFreshProcessRecovery=await child(spec,'recovery');
    assert.deepEqual(report.recovery.identity,report.duplicateFreshProcessRecovery.identity);
    for(const recipient of report.recipients){
      const member=report.recovery.memberAttempts[recipient],payment=report.recovery.payments[recipient];
      assert.equal(member.signature,report.recovery.identity.signature);assert.equal(member.state,'verified');
      assert.equal(member.proof.payoutTransactionVerified,true);assert.equal(payment.status,'paid');assert.equal(payment.signature,member.signature);
      assert.equal(payment.amountReceived,String(BigInt(spec.amount)/BigInt(report.recipients.length)));
    }
    if(bitmapProbe(spec))report.bitmapProof=await verifyProbeBitmapPayout({connection,spec,plan:await oneProbeRow(store,spec)});
    assert.equal(report.setup.length,4,'Incomplete setup signature inventory; retain the journal for reconciliation.');
    assert.equal(new Set(report.setup.map(row=>row.signature)).size,4);
    report.actualAuthorityDebitLamports='0';
    for(const signature of [...report.setup.map(row=>row.signature),report.recovery.identity.signature]){
      const tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
      assert(tx&&tx.meta?.err===null);assert.equal(String((tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys)[0]),spec.authority);
      assert.equal(tx.transaction.message.header.numRequiredSignatures,1,'Recipients must not sign or pay payout fees.');
      const setup=report.setup.find(row=>row.signature===signature);
      if(setup)assert.equal(sha256(tx.transaction.message.serialize()),setup.messageHash);
      else assert.equal(sha256(tx.transaction.message.serialize()),report.recovery.identity.messageHash);
      assert([...tx.meta.preBalances,...tx.meta.postBalances].every(value=>Number.isSafeInteger(value)&&value>=0));
      const debit=BigInt(tx.meta.preBalances[0])-BigInt(tx.meta.postBalances[0]);
      assert(debit>=0n);report.actualAuthorityDebitLamports=String(BigInt(report.actualAuthorityDebitLamports)+debit);
    }
    assert(BigInt(report.actualAuthorityDebitLamports)<=BigInt(spec.maximumAuthorityDebitLamports),'Actual attributable authority debits exceed approved cap.');
    assert(await connection.getBalance(new PublicKey(spec.authority),'finalized')>=3000000000,'Protected authority reserve was not preserved.');
    report.recipientFeesLamports='0';
    report.status='verified';report.limits=(bitmapProbe(spec)?'Actual default execute() with one isolated holder plan and two-leaf bitmap batch per asset.':'One selected-ID legacy-receipt payout per asset.')+' Injected lost submission acknowledgement after real RPC acceptance, blocked first confirmation RPC then child SIGKILL, signer-free recovery read timeout, original finalized proof and duplicate fresh-process recovery. Does not establish full HTTP worker capacity, authority rotation or container crash acceptance.';
  }catch(error){report.error=redacted(error);process.exitCode=1;}
  await durableJson(reportPath,report);console.log(JSON.stringify({reportPath,...report}));
}
try{if(values.prepare)await prepare();else await run();}catch(error){console.error(redacted(error));process.exitCode=1;}
