import assert from 'node:assert/strict';
import {readFile,mkdir,open,rename,unlink} from 'node:fs/promises';
import {readFileSync,writeFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';
import {Connection,Keypair,PublicKey,Transaction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {OnlinePumpSdk,PUMP_SDK} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {buildTradeTransaction,submitTrade,fetchBondingCurveSnapshot} from '../../pump-trading.js';
import {createChain} from './chain.mjs';
import {migrationBudget,graduationBudget} from './community-positive-controls.mjs';
import {verifyPumpMigrationTransaction} from '../../server/community-snapshot.mjs';
import {DEVNET_GENESIS_HASH,PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
import {readProgramDataEvidence} from '../../server/automatic-reward-chain.mjs';
import {fenceRewardLedgerDirectory} from '../../server/reward-store-durability.mjs';
import {createCommunityBuySigner,releaseReconciledRunnerLock,recoverCommunityStageCompletions} from './community-live-journal.mjs';
import {acquireCommunityRunnerLock} from './community-runner-lock.mjs';
import {findRecentCommunityMigration} from '../../server/community-migration-discovery.mjs';
import {validateCommunityRunState,validateCommunitySetupStorage,persistCommunityRunWire,assertCommunityWireOnDisk} from './community-runner-envelope.mjs';
process.on('uncaughtException',error=>{console.error(String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]'));process.exit(1);});
// Operational stages are deliberately separate. No automatic finally cleanup,
// replacement signature, synthetic snapshot, authority key or owner key access.
const [action,revision,directoryArg,armedBudgetFile]=process.argv.slice(2);
const MINT='BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB',FUNDER='47W7HSNkRYeTax4FeeVeDnFK747BCzhtFzeBSz9zgyhc';
assert(['fund','buy','migrate-capture','reconcile'].includes(action)&&/^[a-f0-9]{40}$/.test(revision||'')&&directoryArg&&armedBudgetFile,
 'Usage: node scripts/devnet-e2e/community-positive-live.mjs <fund|buy|migrate-capture|reconcile> <exactRevision> <privateRunDirectory> <freshArmedBudgetExport.json>');
assert.equal(process.env.QA_COMMUNITY_POSITIVE_APPROVED,revision,'Root live authorization for this exact revision is required.');
const directory=resolve(directoryArg);assert(directory.replaceAll('\\','/').includes('/.secrets/'),'Run journal must remain private.');
await mkdir(directory,{recursive:true,mode:0o700});
const runnerLock=await acquireCommunityRunnerLock({directory,action});
async function save(file,value){await runnerLock.assertHeld();if(file===statePath)validateCommunityRunState(value);const temp=file+'.tmp';const h=await open(temp,'w',0o600);try{await h.writeFile(JSON.stringify(value,null,2));await h.sync();}finally{await h.close();}
 await rename(temp,file);await fenceRewardLedgerDirectory(directory);assert.deepEqual(JSON.parse(await readFile(file,'utf8')),JSON.parse(JSON.stringify(value)));}
const statePath=join(directory,'state.json');let state;try{state=JSON.parse(await readFile(statePath,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;state={version:1,mint:MINT,revision,wires:{},completed:{}};await save(statePath,state);}
assert(state.version===1&&state.mint===MINT&&state.revision===revision&&state.wires&&state.completed);
validateCommunityRunState(state);
const readState=async()=>validateCommunityRunState(JSON.parse(await readFile(statePath,'utf8')));
// A successful stage releases the lock; uncertainty retains it for operator
// reconciliation before any later stage or replacement action.
const connection=new Connection((await readFile('.secrets/onchain-current-policy-rpc-url','utf8')).trim(),{commitment:'finalized',disableRetryOnRateLimit:true});
assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
const token=(await readFile('.secrets/funded-vip-devnet-20261201/secrets/api-token','utf8')).trim(),cookies=new Map();
async function api(path,input,wallet){const response=await fetch('https://funded.vip'+path,{method:input?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(30000),
 headers:{authorization:`Bearer ${token}`,origin:'https://funded.vip',...(input?{'content-type':'application/json'}:{}),...(wallet&&cookies.has(wallet)?{cookie:cookies.get(wallet)}:{}),...(path==='/api/airdrops/claims/prepare'?{prefer:'respond-async'}:{})},...(input?{body:JSON.stringify(input)}:{})});
 const result=await response.json();if(!response.ok)throw Error(`API ${path}: ${response.status} ${result.error||'Unavailable'}`);
 const cookie=response.headers.getSetCookie?.().find(v=>v.startsWith('funded_referral_session='));if(cookie&&wallet)cookies.set(wallet,cookie.split(';')[0]);return result;}
assert.equal((await api('/api/status')).build,revision);const fees=await api('/api/service-fees');assert.equal(fees.cluster,'devnet');assert.equal(fees.policy.tradeBps,100);assert(fees.tradeReferrals?.enabled&&fees.tradeReferrals.ready);
const program=await readProgramDataEvidence(connection,new PublicKey(PROGRAM_ID));assert(program.account?.executable&&program.sha256===PROGRAM_DATA_SHA256);
const armed=JSON.parse(await readFile(armedBudgetFile,'utf8'));assert.equal(armed.deployedRevision,revision);assert.equal(armed.budget?.mint,MINT);assert.equal(armed.budget?.limitLamports,'50000000');
assert.equal(armed.budget?.authority,'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y');assert.equal(armed.budget?.approvedHash,PROGRAM_DATA_SHA256);assert.equal(armed.budget?.programId,PROGRAM_ID);
assert(Date.now()-Date.parse(armed.checkedAt)>=0&&Date.now()-Date.parse(armed.checkedAt)<300000,'Fresh normal-store cap export required.');
async function persist(attempt,label){return persistCommunityRunWire({state,attempt,label,save:()=>save(statePath,state),readState});}
const rawSend=connection.sendRawTransaction.bind(connection);connection.sendRawTransaction=async(wire,options)=>{
 validateCommunityRunState(state);assert.equal(wire[0],1,'One QA signer is required.');const signature=bs58.encode(wire.subarray(1,65)),row=state.wires[signature];
 assert(row&&row.transactionBase64===Buffer.from(wire).toString('base64'),'Exact signed wire must be durable before any broadcast.');row.attempted=true;await save(statePath,state);
 await assertCommunityWireOnDisk({state,signature,wire,readState});await runnerLock.assertHeld();return rawSend(wire,options);};
async function receipt(signature){validateCommunityRunState(state);const current=state.wires[signature];assert(current,'Original wire is absent.');
 await assertCommunityWireOnDisk({state,signature,wire:Buffer.from(current.transactionBase64,'base64'),readState});
 const s=(await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value?.[0],tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 assert(s?.confirmationStatus==='finalized'&&s.err===null&&tx?.meta?.err===null&&Number.isSafeInteger(tx.slot)&&tx.slot>0&&s.slot===tx.slot,'Original signature remains uncertain or failed; stop.');
 const original=state.wires[signature];assert(original?.transactionBase64);const signed=Transaction.from(Buffer.from(original.transactionBase64,'base64'));
 assert(signed.verifySignatures()&&bs58.encode(signed.signature)===signature);assert(tx.transaction.message.serialize().equals(signed.serializeMessage()));
 assert.deepEqual(tx.transaction.signatures,[signature]);const count=(tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys).length;
 assert(tx.meta.preBalances.length===count&&tx.meta.postBalances.length===count&&tx.meta.preBalances.every(v=>Number.isSafeInteger(v)&&v>=0)&&tx.meta.postBalances.every(v=>Number.isSafeInteger(v)&&v>=0));
 assert(Number.isSafeInteger(tx.meta.fee)&&tx.meta.fee>=0);const debit=tx.meta.preBalances[0]-tx.meta.postBalances[0];assert(Number.isSafeInteger(debit)&&debit>=tx.meta.fee);
 if(original.label==='fund'){
  assert.equal(String(signed.feePayer),FUNDER);const keys=tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys,index=keys.findIndex(k=>String(k)===state.wallet);
  assert(index>=0&&tx.meta.postBalances[index]-tx.meta.preBalances[index]===398000000,'Original funding recipient delta differs.');
 }
 if(original.label==='migrate-capture')verifyPumpMigrationTransaction({transaction:tx,launchMint:MINT});
 original.payerDebitLamports=String(debit);original.finalizedSlot=tx.slot;await save(statePath,state);return tx;}
async function finalized(signature){for(let n=0;n<80;n++){const s=(await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value?.[0];
 if(s?.confirmationStatus==='finalized')return receipt(signature);await new Promise(r=>setTimeout(r,1500));}throw Error('Original signature needs reconciliation; no next action.');}
connection.confirmTransaction=async({signature})=>{await finalized(signature);return {value:{err:null}};};
for(const row of Object.values(state.wires)){assert(row.attempted,'Signed but never attempted original needs explicit operator reconciliation; do not replace or auto-broadcast.');await receipt(row.signature);}
await recoverCommunityStageCompletions({state,save:()=>save(statePath,state),recordBuy:row=>api('/api/trade-referrals/record',{quoteId:row.quoteId,signature:row.signature})});
if(action==='reconcile'){
 await releaseReconciledRunnerLock({state,prove:receipt,remove:()=>runnerLock.release()});
 console.log(JSON.stringify({mint:MINT,revision,finalized:Object.values(state.wires).map(r=>({label:r.label,signature:r.signature,slot:r.finalizedSlot}))}));process.exit(0);
}
let privateKey;try{privateKey=(await readFile(join(directory,'graduator.key'),'utf8')).trim();}catch(e){if(e.code!=='ENOENT')throw e;assert.equal(action,'fund');const generated=Keypair.generate();privateKey=bs58.encode(generated.secretKey);await save(join(directory,'graduator-key-backup.json'),{secretKey:privateKey});const h=await open(join(directory,'graduator.key'),'wx',0o600);try{await h.writeFile(privateKey);await h.sync();}finally{await h.close();}await fenceRewardLedgerDirectory(directory);}
const graduator=Keypair.fromSecretKey(bs58.decode(privateKey)),wallet=String(graduator.publicKey);if(state.wallet)assert.equal(state.wallet,wallet);else{state.wallet=wallet;await save(statePath,state);}
const chain=createChain(connection,{persistSigned:attempt=>persist(attempt,action)});
if(action==='fund'){
 assert(!Object.values(state.wires).some(row=>row.label==='fund'),'Funding original already exists.');
 const funder=Keypair.fromSecretKey(bs58.decode((await readFile('.secrets/e2e-run/funder.key','utf8')).trim()));assert.equal(String(funder.publicKey),FUNDER);
 graduationBudget({funderBalance:await connection.getBalance(funder.publicKey,'finalized'),buyMax:368650000,appFee:3650000,setup:3000000,migration:20000000,network:50000});
 assert.equal(await connection.getBalance(graduator.publicKey,'finalized'),0);const signature=await chain.transfer(funder,graduator.publicKey,398000000n);const actual=await receipt(signature);
 const keys=actual.transaction.message.accountKeys||actual.transaction.message.staticAccountKeys,index=keys.findIndex(k=>k.equals(graduator.publicKey));assert(index>=0&&actual.meta.postBalances[index]-actual.meta.preBalances[index]===398000000);
 assert(await connection.getBalance(funder.publicKey,'finalized')>1137000000);state.completed.fund=signature;
}else if(action==='buy'){
 assert(state.completed.fund&&!state.completed.buy&&!Object.values(state.wires).some(row=>row.label==='buy:trade'));
 const challenge=await api('/api/referrals/session/prepare',{wallet});await api('/api/referrals/session/verify',{wallet,challengeId:challenge.challengeId,signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge.statement),graduator.secretKey))},wallet);
 const quoteProvider=input=>api('/api/trade-referrals/quote',input,wallet),prepared=await buildTradeTransaction({connection,mint:MINT,user:graduator.publicKey,side:'buy',amount:0.365,slippagePercent:1,feeOwner:fees.tradeRecipient,feeBps:100,tradeReferralQuoteProvider:quoteProvider});
 assert(BigInt(prepared.feeLamports)<=3650000n);const setupFile=join(directory,'setup-storage.json'),setupRows=validateCommunitySetupStorage((()=>{try{return JSON.parse(readFileSync(setupFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return {};}})());
 const setupStorage={getItem:key=>{validateCommunitySetupStorage(setupRows);return setupRows[key]??null;},setItem:(key,value)=>{validateCommunitySetupStorage(setupRows);setupRows[key]=value;validateCommunitySetupStorage(setupRows);writeFileSync(setupFile,JSON.stringify(setupRows));const fd=openSync(setupFile,'r');try{fsyncSync(fd);}finally{closeSync(fd);}const disk=validateCommunitySetupStorage(JSON.parse(readFileSync(setupFile,'utf8')));assert.equal(disk[key],value);}};
 const provider=createCommunityBuySigner({state,wallet:graduator.publicKey,save:()=>save(statePath,state),finalizeOriginal:receipt,
  sign:async tx=>{await runnerLock.assertHeld();tx.partialSign(graduator);return tx;},simulate:async tx=>{
   const {VersionedTransaction}=await import('@solana/web3.js'),unsigned=new VersionedTransaction(tx.compileMessage());
   const before=await connection.getBalance(graduator.publicKey,'finalized'),simulation=await connection.simulateTransaction(unsigned,{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',accounts:{encoding:'base64',addresses:[wallet]}});
   assert.equal(simulation.value.err,null);const after=simulation.value.accounts?.[0]?.lamports;assert(Number.isSafeInteger(after)&&before-after<=375350000&&before-after>=0,'Actual buy/setup debit exceeds bound.');
   return before-after;}});
 const result=await submitTrade({connection,mint:MINT,user:graduator.publicKey,side:'buy',amount:0.365,slippagePercent:1,feeOwner:fees.tradeRecipient,feeBps:100,preparedTrade:prepared,tradeReferralQuoteProvider:quoteProvider,setupStorage,provider,
  onSetupPrepared:async row=>{assert.equal(state.wires[row.signature]?.transactionBase64,row.transactionBase64);Object.assign(state.wires[row.signature],row);await save(statePath,state);},
  onPrepared:async row=>{Object.assign(state.wires[row.signature],row,{quoteId:prepared.feePolicy.tradeReferralQuote.id});await save(statePath,state);}});
 await finalized(result.signature);await api('/api/trade-referrals/record',{quoteId:result.feePolicy.tradeReferralQuote.id,signature:result.signature},wallet);state.completed.buy=result.signature;
}else{
 assert(state.completed.buy);let signature=state.completed.migration;
 if(!signature){
 const sdk=new OnlinePumpSdk(connection),curve=await fetchBondingCurveSnapshot({connection,mint:MINT});assert.equal(curve.complete,true,'Actual finalized curve must complete first.');
 const pool=canonicalPumpPoolPda(new PublicKey(MINT),NATIVE_MINT);
 if(await connection.getAccountInfo(pool,'finalized')){
  signature=await findRecentCommunityMigration(connection,MINT);assert(signature,'Canonical pool exists but its genuine initialization cannot be captured within256slots; stop.');
 }else{
 const global=await sdk.fetchGlobal(),mintInfo=await connection.getAccountInfo(new PublicKey(MINT),'finalized');const ix=await PUMP_SDK.migrateV2Instruction({withdrawAuthority:global.withdrawAuthority,mint:new PublicKey(MINT),user:graduator.publicKey,quoteMint:NATIVE_MINT,baseTokenProgram:mintInfo.owner,quoteTokenProgram:TOKEN_PROGRAM_ID});
 const latest=await connection.getLatestBlockhash('finalized'),tx=new Transaction({feePayer:graduator.publicKey,recentBlockhash:latest.blockhash}).add(ComputeBudgetProgram.setComputeUnitLimit({units:1000000}),ix);
 const {VersionedTransaction}=await import('@solana/web3.js'),unsigned=new VersionedTransaction(tx.compileMessage()),sim=await connection.simulateTransaction(unsigned,{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',accounts:{encoding:'base64',addresses:[wallet]}});
 const fee=(await connection.getFeeForMessage(tx.compileMessage(),'finalized')).value;migrationBudget({complete:curve.complete,poolAbsent:true,simulationError:sim.value.err,payerBefore:await connection.getBalance(graduator.publicKey,'finalized'),payerAfter:sim.value.accounts?.[0]?.lamports,fee,wireBytes:unsigned.serialize().length});
 signature=await chain.sendFinalized(tx.instructions,[graduator]);await receipt(signature);
 }
 state.completed.migration=signature;await save(statePath,state);
 }
 const original=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});verifyPumpMigrationTransaction({transaction:original,launchMint:MINT});
 assert(await connection.getSlot('finalized')-original.slot<=256,'Original migration bank is outside the genuine capture window; no replacement cutoff.');
 const archiveDirectory=join(directory,'independent-archive');const capture=new Promise((done,fail)=>{const child=spawn(process.execPath,['scripts/devnet-e2e/community-positive-acceptance.mjs','capture',signature,archiveDirectory],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});let errors='';child.stdout.on('data',b=>process.stdout.write(b));child.stderr.on('data',b=>{errors+=b;});child.on('error',fail);child.on('exit',code=>code===0?done():fail(Error(errors||'Independent exact-bank capture failed')));});
 const outcomes=await Promise.allSettled([capture,api('/api/airdrops/claims/prepare',{mint:MINT,migrationSignature:signature})]);assert(outcomes.every(row=>row.status==='fulfilled'),'Exact original capture/preparation failed; hold all funds and reconcile, never fabricate replacement cutoff.');
 state.completed.capture=true;
}
await save(statePath,state);await runnerLock.release();
console.log(JSON.stringify({mint:MINT,revision,wallet,completed:state.completed,remainingLamports:await connection.getBalance(graduator.publicKey,'finalized'),note:'No automatic sell/refund. Root must reconcile originals and verify normal delivery first.'}));
