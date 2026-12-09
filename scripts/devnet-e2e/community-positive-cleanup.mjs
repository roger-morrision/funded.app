import assert from 'node:assert/strict';import {readFile,open,rename} from 'node:fs/promises';import {readFileSync,writeFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';import {createHash} from 'node:crypto';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {Connection,PublicKey,Keypair,Transaction,SystemProgram,VersionedTransaction} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,getMint,unpackAccount,createCloseAccountInstruction,ASSOCIATED_TOKEN_PROGRAM_ID,NATIVE_MINT} from '@solana/spl-token';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {buildTradeTransaction,submitTrade} from '../../pump-trading.js';import {verifyAppTradeReferralReceipt} from '../../server/app-trade-referral-receipt.mjs';
import {validateCommunitySetupStorage} from './community-runner-envelope.mjs';
import {loadCleanupEligibility} from './community-aborted-cleanup.mjs';
import {parseCleanupRuntimeUpgrade,assertCleanupRuntimeAuthorization,assertCleanupRuntimeDeployment,assertCleanupRuntimeUpgradeState} from './community-cleanup-runtime-upgrade.mjs';
import {parseCleanupCreditOptions,archiveEmptyCleanupState} from './community-holder-credit.mjs';
import {verifyCleanupRewardCredits} from './community-reward-credit.mjs';
import {acquireCommunityRunnerLock} from './community-runner-lock.mjs';import {DEVNET_GENESIS_HASH,PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
import {fenceRewardLedgerDirectory} from '../../server/reward-store-durability.mjs';
import {cleanupSellAmount,verifyCleanupBaseReceipt,verifyCleanupSellReceipt,verifyCleanupRefundReceipt,verifiedEmptyCleanupAta,validateCleanupState,createCleanupJournal} from './community-cleanup-journal.mjs';
process.on('uncaughtException',error=>{console.error(String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]'));process.exit(1);});
const [action,localRevision,deployedRevision,privateDirectory,bundleFile,...flags]=process.argv.slice(2),MINT='BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB',FUNDER='47W7HSNkRYeTax4FeeVeDnFK747BCzhtFzeBSz9zgyhc';
assert(['sell','close-refund','reconcile'].includes(action)&&[localRevision,deployedRevision].every(v=>/^[a-f0-9]{40}$/.test(v||''))&&privateDirectory&&bundleFile,
 'Usage: node scripts/devnet-e2e/community-positive-cleanup.mjs <sell|close-refund|reconcile> <committedLocalRevision> <deployedRevision> <privateRunDirectory> <bundle.json> [--aborted-run] [--incoming-holder-credit <proof.json> | --incoming-reward-credit <proof.json>] [--archive-empty-state] [--runtime-revision <newCommittedHead> --current-deployment <exactCurrentBuild>]');
const runtime=parseCleanupRuntimeUpgrade(flags,{action,localRevision,deployedRevision}),options=parseCleanupCreditOptions(runtime.remainingFlags,{action}),{abortedRun}=options;
const execute=promisify(execFile),currentHead=(await execute('git',['rev-parse','HEAD'])).stdout.trim();
const runtimeProvenance=assertCleanupRuntimeAuthorization({runtime,abortedRun,currentHead});
const ownFiles=['scripts/devnet-e2e/community-positive-cleanup.mjs','scripts/devnet-e2e/community-cleanup-runtime-upgrade.mjs','scripts/devnet-e2e/community-holder-credit.mjs','scripts/devnet-e2e/community-reward-credit.mjs','scripts/devnet-e2e/community-cleanup-journal.mjs','scripts/devnet-e2e/community-aborted-cleanup.mjs','scripts/devnet-e2e/community-positive-proof.mjs',
 'scripts/devnet-e2e/community-runner-lock.mjs','scripts/devnet-e2e/community-runner-envelope.mjs','scripts/devnet-e2e/config.mjs','pump-trading.js','phantom-mobile-crypto.js',
 'trade-account-setup.js','funded-burn.js','server/app-trade-referral-receipt.mjs','package.json','package-lock.json'];
await execute('git',['ls-files','--error-unmatch',...ownFiles]);await execute('git',['diff','--quiet','HEAD','--',...ownFiles]);
const directory=resolve(privateDirectory);assert(directory.replaceAll('\\','/').includes('/.secrets/'));
const lock=await acquireCommunityRunnerLock({directory,action:action==='reconcile'?'reconcile':'cleanup'}),statePath=join(directory,'cleanup-state.json');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),safe=value=>{assert(Number.isSafeInteger(value)&&value>=0);return BigInt(value);};
const connection=new Connection((await readFile('.secrets/onchain-current-policy-rpc-url','utf8')).trim(),{commitment:'finalized',disableRetryOnRateLimit:true});assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
const token=(await readFile('.secrets/funded-vip-devnet-20261201/secrets/api-token','utf8')).trim();let cookie='';
async function api(path,input){const response=await fetch('https://funded.vip'+path,{method:input?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(30000),headers:{origin:'https://funded.vip',authorization:`Bearer ${token}`,...(input?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{})},...(input?{body:JSON.stringify(input)}:{})});
 const value=await response.json();if(!response.ok)throw Error(`API ${path}: ${response.status} ${value.error||'Unavailable'}`);const session=response.headers.getSetCookie?.().find(v=>v.startsWith('funded_referral_session='));if(session)cookie=session.split(';')[0];return value;}
const deploymentStatus=await api('/api/status'),fees=await api('/api/service-fees');assertCleanupRuntimeDeployment({runtime,status:deploymentStatus,fees});
const eligibility=await loadCleanupEligibility({connection,bundleFile,directory,deployedRevision,abortedRun}),{original,originalBytes}=eligibility;
const wallet=new PublicKey(original.wallet),mint=new PublicKey(MINT),mintInfo=await connection.getAccountInfo(mint,'finalized');assert(mintInfo);
const tokenProgram=mintInfo.owner,mintState=await getMint(connection,mint,'finalized',tokenProgram),decimals=mintState.decimals,ata=getAssociatedTokenAddressSync(mint,wallet,false,tokenProgram);
let expectedNative=0n,genuineRaw=0n,originalSpent=0n,originalNetwork=0n;
function tokenDelta(tx){let total=0n;for(const [rows,sign] of [[tx.meta.preTokenBalances,-1n],[tx.meta.postTokenBalances,1n]]){assert(Array.isArray(rows));for(const row of rows)if(row.mint===MINT&&row.owner===String(wallet)){assert(row.uiTokenAmount.decimals===decimals&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount.amount));total+=sign*BigInt(row.uiTokenAmount.amount);}}return total;}
for(const row of Object.values(original.wires)){
 assert(row.attempted);const status=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0],tx=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const signed=Transaction.from(Buffer.from(row.transactionBase64,'base64')),payer=String(signed.feePayer);verifyCleanupBaseReceipt({row:{...row,wallet:payer},tx,status});
 const addresses=(tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys).map(k=>String(k)),index=addresses.indexOf(String(wallet));if(index>=0){const delta=safe(tx.meta.postBalances[index])-safe(tx.meta.preBalances[index]);expectedNative+=delta;if(delta<0n)originalSpent-=delta;}
 if(payer===String(wallet))originalNetwork+=safe(tx.meta.fee);genuineRaw+=tokenDelta(tx);
}
assert(genuineRaw>0n&&originalSpent<=398000000n&&originalNetwork<=50000n);
let incoming={totalLamports:'0',credits:[]},incomingBinding={};if(options.incomingHolderBundleFile){
 const bytes=await readFile(options.incomingHolderBundleFile);incoming=await verifyCleanupRewardCredits({bundle:JSON.parse(bytes),connection});
 incomingBinding={incomingHolderBundleHash:hash(bytes),incomingHolderCredits:incoming.credits};
}
expectedNative+=BigInt(incoming.totalLamports);
const binding={mint:MINT,wallet:String(wallet),funder:FUNDER,localRevision,deployedRevision,originalStateHash:hash(originalBytes),...eligibility.binding,...incomingBinding,genuineRaw:String(genuineRaw),tokenProgram:String(tokenProgram),decimals,originalSpentLamports:String(originalSpent),originalNetworkLamports:String(originalNetwork)};
if(options.archiveEmptyState){const expected=Object.fromEntries(Object.entries(binding).filter(([key])=>!['localRevision','incomingHolderBundleHash','incomingHolderCredits'].includes(key)));await archiveEmptyCleanupState({directory,expected,verifiedIncomingCredits:incoming.credits,assertHeld:()=>lock.assertHeld()});}
let state;try{state=validateCleanupState(JSON.parse(await readFile(statePath,'utf8')));}catch(error){if(error.code!=='ENOENT')throw error;assert(!runtime.enabled,'Runtime upgrade requires its existing original cleanup journal.');state={version:1,...binding,actions:{}};}
for(const [key,value] of Object.entries(binding))assert.deepEqual(state[key],value,'Cleanup immutable source identity changed.');
assertCleanupRuntimeUpgradeState({runtime,action,state,fees});
async function save(){await lock.assertHeld();validateCleanupState(state);const path=statePath+'.tmp',handle=await open(path,'w',0o600);try{await handle.writeFile(JSON.stringify(state,null,2));await handle.sync();}finally{await handle.close();}await rename(path,statePath);await fenceRewardLedgerDirectory(directory);assert.deepEqual(JSON.parse(await readFile(statePath,'utf8')),state);}
if(!runtime.enabled)await save();const read=async()=>validateCleanupState(JSON.parse(await readFile(statePath,'utf8'))),journal=createCleanupJournal({state,save,read});
async function prove(row){const [tx,statuses]=await Promise.all([connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})]),status=statuses.value?.[0];
 if(row.label==='sell'){const proof=await verifyCleanupSellReceipt({row,tx,status,verifyAppFee:(quote,signature)=>verifyAppTradeReferralReceipt({connection,quote,signature})});assert(BigInt(proof.networkFeeLamports)<=BigInt(row.networkFeeCapLamports));await api('/api/trade-referrals/record',{quoteId:row.quote.id,signature:row.signature});return proof;}
 if(row.label==='close-refund'){const proof=verifyCleanupRefundReceipt({row,tx,status});assert.equal(proof.networkFeeLamports,row.networkFeeCapLamports);assert.equal(await connection.getAccountInfo(ata,'finalized'),null);assert.equal(await connection.getBalance(wallet,'finalized'),0);return proof;}
 const base=verifyCleanupBaseReceipt({row,tx,status});assert(BigInt(base.networkFeeLamports)<=BigInt(row.networkFeeCapLamports));assert(base.saved.instructions.every(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));const delta=BigInt(base.payerNativeDeltaLamports);assert(delta<=-BigInt(base.networkFeeLamports)&&-delta<=BigInt(row.budgetChargeLamports));return {signature:row.signature,finalized:true,slot:base.slot,networkFeeLamports:base.networkFeeLamports,setupDebitLamports:String(-delta)};
}
await journal.proveAll(prove);
let cleanupDelta=0n;for(const row of Object.values(state.actions)){const tx=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});cleanupDelta+=safe(tx.meta.postBalances[0])-safe(tx.meta.preBalances[0]);}
assert.equal(safe(await connection.getBalance(wallet,'finalized')),expectedNative+cleanupDelta,'Unexplained native funding or debit must be reconciled first.');
async function checkRuntimeBeforePrivateUse(){
 if(!runtime.enabled)return;const status=await api('/api/status'),currentFees=await api('/api/service-fees');assertCleanupRuntimeDeployment({runtime,status,fees:currentFees});assertCleanupRuntimeUpgradeState({runtime,action,state,fees:currentFees,complete:true});
}
await checkRuntimeBeforePrivateUse();
if(action==='reconcile'){await lock.release();console.log(JSON.stringify({scope:'community-cleanup',runtime:runtimeProvenance,acceptance:eligibility.acceptance,mint:MINT,actions:Object.values(state.actions).map(row=>({label:row.label,signature:row.signature,proof:row.proof}))}));process.exit(0);}
const signer=Keypair.fromSecretKey(bs58.decode((await readFile(join(directory,'graduator.key'),'utf8')).trim()));assert(signer.publicKey.equals(wallet));
const rawSend=connection.sendRawTransaction.bind(connection);connection.sendRawTransaction=async(wire,options)=>{await journal.beforeSend(bs58.encode(wire.subarray(1,65)),wire);await lock.assertHeld();return rawSend(wire,options);};
function budget(nextCharge,nextFee){const rows=Object.values(state.actions);const charges=rows.reduce((sum,row)=>sum+BigInt(row.budgetChargeLamports),0n),network=rows.reduce((sum,row)=>sum+BigInt(row.networkFeeCapLamports),0n);
 assert(originalSpent+charges+nextCharge<=398000000n,'Cleanup exceeds the original funded expense envelope.');assert(originalNetwork+network+nextFee<=50000n,'Cleanup exceeds the original network-fee allowance.');}
async function finalized(signature){for(let n=0;n<80;n++){const status=(await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value?.[0];if(status?.confirmationStatus==='finalized'){await journal.proveAll(prove);return;}await new Promise(r=>setTimeout(r,1500));}throw Error('Original cleanup signature needs reconciliation.');}
if(action==='sell'){
 assert(!Object.hasOwn(state.actions,'sell'),'The one approved sell already has an original signature.');const info=await connection.getAccountInfo(ata,'finalized');assert(info?.owner.equals(tokenProgram));const account=unpackAccount(ata,info,tokenProgram);assert(account.owner.equals(wallet)&&account.mint.equals(mint)&&account.amount===genuineRaw&&account.isInitialized&&!account.isFrozen);
 const owned=await connection.getTokenAccountsByOwner(wallet,{mint},'finalized');assert(owned.value.every(row=>row.pubkey.equals(ata)||unpackAccount(row.pubkey,row.account,tokenProgram).amount===0n),'Unexpected noncanonical Bk token holdings.');
 const amount=cleanupSellAmount(String(genuineRaw),decimals),challenge=await api('/api/referrals/session/prepare',{wallet:String(wallet)});await api('/api/referrals/session/verify',{wallet:String(wallet),challengeId:challenge.challengeId,signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge.statement),signer.secretKey))});
 const quoteProvider=input=>api('/api/trade-referrals/quote',input),prepared=await buildTradeTransaction({connection,side:'sell',mint:MINT,user:wallet,amount,slippagePercent:1,feeOwner:fees.tradeRecipient,feeBps:100,tradeReferralQuoteProvider:quoteProvider});
 const setupFile=join(directory,'cleanup-setup-storage.json'),setupRows=validateCommunitySetupStorage((()=>{try{return JSON.parse(readFileSync(setupFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return {};}})());
 const setupStorage={getItem:key=>{validateCommunitySetupStorage(setupRows);return setupRows[key]??null;},setItem:(key,value)=>{setupRows[key]=value;validateCommunitySetupStorage(setupRows);writeFileSync(setupFile,JSON.stringify(setupRows));const fd=openSync(setupFile,'r');try{fsyncSync(fd);}finally{closeSync(fd);}assert.deepEqual(JSON.parse(readFileSync(setupFile,'utf8')),setupRows);}};
 const provider={signTransaction:async transaction=>{
  await journal.proveAll(prove);const setup=transaction.instructions.every(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
  const identity=JSON.stringify(transaction.instructions.map(ix=>({keys:ix.keys.map(k=>String(k.pubkey)),data:Buffer.from(ix.data).toString('base64')})));
  const label=setup?'sell-setup:'+hash(Buffer.from(identity)):'sell';
  return (await journal.prepare(label,async()=>{const fee=safe((await connection.getFeeForMessage(transaction.compileMessage(),'confirmed')).value),rentCap=3000000n,appFee=setup?0n:BigInt(prepared.feePolicy.tradeReferralQuote.feeRaw);budget(fee+rentCap+appFee,fee);
   const minimum=setup?0n:BigInt(prepared.minimumOutputAmount.toString())-appFee-fee-rentCap;assert(setup||minimum>0n);
   const before=safe(await connection.getBalance(wallet,'finalized')),simulation=await connection.simulateTransaction(new VersionedTransaction(transaction.compileMessage()),{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized',accounts:{encoding:'base64',addresses:[String(wallet)]}});assert.equal(simulation.value.err,null);
   const after=safe(simulation.value.accounts?.[0]?.lamports);assert(setup?before-after<=fee+rentCap&&before-after>=fee:after-before>=minimum,'Actual unsigned cleanup simulation violates its debit or credit bound.');
   await lock.assertHeld();transaction.partialSign(signer);const signature=bs58.encode(transaction.signature);return {label,signature,transactionBase64:transaction.serialize().toString('base64'),wallet:String(wallet),mint:MINT,ata:String(ata),tokenProgram:String(tokenProgram),decimals,
    tokenAmountRaw:String(genuineRaw),minimumNetLamports:String(minimum),budgetChargeLamports:String(fee+rentCap+appFee),networkFeeCapLamports:String(fee),...(setup?{}:{quote:prepared.feePolicy.tradeReferralQuote})};})).transactionBase64;
 }};
 const productionProvider={signTransaction:async transaction=>Transaction.from(Buffer.from(await provider.signTransaction(transaction),'base64'))};
 const result=await submitTrade({connection,provider:productionProvider,side:'sell',mint:MINT,user:wallet,amount,slippagePercent:1,feeOwner:fees.tradeRecipient,feeBps:100,preparedTrade:prepared,tradeReferralQuoteProvider:quoteProvider,setupStorage,
  onSetupPrepared:async row=>{const entry=Object.entries(state.actions).find(([,value])=>value.signature===row.signature);assert(entry&&entry[1].transactionBase64===row.transactionBase64);await journal.patch(entry[0],{lastValidBlockHeight:row.lastValidBlockHeight});},
  onPrepared:async row=>{assert(state.actions.sell?.signature===row.signature);await journal.patch('sell',{lastValidBlockHeight:row.lastValidBlockHeight,quote:prepared.feePolicy.tradeReferralQuote});}});
 await finalized(result.signature);
}else{
 assert(state.actions.sell?.proof?.finalized===true&&!Object.hasOwn(state.actions,'close-refund'));await prove(state.actions.sell);
 const info=await connection.getAccountInfo(ata,'finalized'),verified=verifiedEmptyCleanupAta({info,mint,wallet,tokenProgram}),balance=safe(await connection.getBalance(wallet,'finalized')),latest=await connection.getLatestBlockhash('finalized');
 let transaction=new Transaction({feePayer:wallet,recentBlockhash:latest.blockhash}).add(createCloseAccountInstruction(ata,new PublicKey(FUNDER),wallet,[],tokenProgram),SystemProgram.transfer({fromPubkey:wallet,toPubkey:new PublicKey(FUNDER),lamports:1}));
 const fee=safe((await connection.getFeeForMessage(transaction.compileMessage(),'finalized')).value);budget(fee,fee);assert(balance>fee);const refund=balance-fee;
 transaction=new Transaction({feePayer:wallet,recentBlockhash:latest.blockhash}).add(createCloseAccountInstruction(ata,new PublicKey(FUNDER),wallet,[],tokenProgram),SystemProgram.transfer({fromPubkey:wallet,toPubkey:new PublicKey(FUNDER),lamports:Number(refund)}));
 assert.equal(safe((await connection.getFeeForMessage(transaction.compileMessage(),'finalized')).value),fee);const simulated=await connection.simulateTransaction(new VersionedTransaction(transaction.compileMessage()),{sigVerify:false,replaceRecentBlockhash:true,commitment:'finalized'});assert.equal(simulated.value.err,null);
 const row=await journal.prepare('close-refund',async()=>{await lock.assertHeld();await checkRuntimeBeforePrivateUse();transaction.sign(signer);return {signature:bs58.encode(transaction.signature),transactionBase64:transaction.serialize().toString('base64'),wallet:String(wallet),mint:MINT,funder:FUNDER,ata:String(ata),tokenProgram:String(tokenProgram),rentLamports:verified.rentLamports,refundLamports:String(refund),budgetChargeLamports:String(fee),networkFeeCapLamports:String(fee),lastValidBlockHeight:latest.lastValidBlockHeight};});
 const sent=await connection.sendRawTransaction(Buffer.from(row.transactionBase64,'base64'),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});assert.equal(sent,row.signature);await finalized(row.signature);
}
await journal.verifyDisk();await lock.release();console.log(JSON.stringify({scope:'community-cleanup',runtime:runtimeProvenance,acceptance:eligibility.acceptance,mint:MINT,wallet:String(wallet),actions:Object.values(state.actions).map(row=>({label:row.label,signature:row.signature,proof:row.proof}))}));
