import assert from 'node:assert/strict';
import {PublicKey,Transaction,SystemProgram,SystemInstruction} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,unpackAccount,createCloseAccountInstruction,NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {assertFreshManifest,assertFreshBootstrapRisk,digest,units,safe,plain} from './community-fresh-manifest.mjs';
import {validateFreshRunState} from './community-fresh-runner.mjs';
import {verifyFreshSignedReceipt} from './community-fresh-proof.mjs';
import {cleanupSellAmount,verifiedEmptyCleanupAta,verifyCleanupSellReceipt} from './community-cleanup-journal.mjs';
import {verifyAppTradeReferralReceipt} from '../../server/app-trade-referral-receipt.mjs';

export function freshOriginalJournalHash({manifest,state}){
 validateFreshRunState(state,manifest);
 const original=Object.fromEntries(Object.entries(state.wires).filter(([,r])=>!r.label.startsWith('sell:')&&r.label!=='refund'));
 return digest({version:state.version,mint:state.mint,wallet:state.wallet,funder:state.funder,proposalHash:state.proposalHash,wires:original});
}
export function createFreshAbortedEvidence({manifest,state,failure}){
 const m=assertFreshManifest(manifest);
 assert(plain(failure)&&['operator-aborted-before-completion','capture-unavailable','expired-incomplete-delivery'].includes(failure.kind)&&/^[a-f0-9]{64}$/.test(failure.reportSha256));
 if(failure.kind==='operator-aborted-before-completion')assert(!Object.values(state.wires).some(r=>r.label==='buy:trade'));
 return{version:1,scope:'fresh-archived-community-aborted',status:'unverified',airdropVerified:false,manifestHash:digest(m),originalJournalHash:freshOriginalJournalHash({manifest:m,state}),mint:m.mint,wallet:m.wallet,funder:m.funder,failure:structuredClone(failure)};
}
export function assertFreshAbortedCleanupAuthorization({manifest,evidence,state,env=process.env}){
 const m=assertFreshBootstrapRisk(manifest,env),e=evidence;
 assert(plain(e)&&e.version===1&&e.scope==='fresh-archived-community-aborted'&&e.status==='unverified'&&e.airdropVerified===false,'Honest unverified aborted fresh evidence is required.');
 for(const [k,v]of Object.entries({manifestHash:digest(m),mint:m.mint,wallet:m.wallet,funder:m.funder}))assert.equal(e[k],v);
 assert(/^[a-f0-9]{64}$/.test(e.originalJournalHash));
 assert(plain(e.failure)&&['operator-aborted-before-completion','capture-unavailable','expired-incomplete-delivery'].includes(e.failure.kind)&&/^[a-f0-9]{64}$/.test(e.failure.reportSha256));
 assert.equal(env.QA_COMMUNITY_FRESH_ABORT_CLEANUP_APPROVED,`${m.localRevision}:${digest(m)}:${digest(e)}`,'Separate exact aborted fresh cleanup approval is required.');
 if(state)assert.equal(e.originalJournalHash,freshOriginalJournalHash({manifest:m,state}),'Original fresh journal differs from the approved forensic evidence.');
 return e;
}
export function assertFreshAbortedInventory({action,actualTokenRaw,genuineTokenRaw,history}){
 const genuine=units(genuineTokenRaw),actual=units(actualTokenRaw);assert(Array.isArray(history));
 const sells=history.filter(r=>r.label==='sell:trade');assert(!history.some(r=>r.label==='refund'),'Original refund exists; reconcile it without replacement.');
 if(action==='sell')assert(genuine>0n&&actual===genuine&&sells.length===0,'Only the exact full genuinely purchased inventory may be sold once.');
 else{assert.equal(action,'refund');assert.equal(actual,0n);if(genuine>0n)assert(sells.length===1&&sells[0].proof?.finalized===true&&sells[0].proof.tokenDebitRaw===genuineTokenRaw&&units(sells[0].proof.netCreditLamports)>0n,'Refund requires the original full genuine sale proof.');else assert.equal(sells.length,0);}
}
export function assertFreshAbortedRefundMessage({manifest,transaction,beforeLamports,feeLamports}){
 const m=assertFreshManifest(manifest),tx=transaction,wallet=new PublicKey(m.wallet),funder=new PublicKey(m.funder);
 assert(tx instanceof Transaction&&tx.feePayer?.equals(wallet)&&[1,2].includes(tx.instructions.length),'Aborted refund requires its exact canonical wallet return.');
 const transfer=SystemInstruction.decodeTransfer(tx.instructions.at(-1));assert(transfer.fromPubkey.equals(wallet)&&transfer.toPubkey.equals(funder));assert.equal(BigInt(transfer.lamports),safe(beforeLamports)-safe(feeLamports));assert(BigInt(transfer.lamports)>0n);
 if(tx.instructions.length===2){const ix=tx.instructions[0],program=ix.programId;assert(program.equals(TOKEN_PROGRAM_ID)||program.equals(TOKEN_2022_PROGRAM_ID));const ata=getAssociatedTokenAddressSync(new PublicKey(m.mint),wallet,false,program),expected=createCloseAccountInstruction(ata,funder,wallet,[],program);assert(ix.data.equals(expected.data));assert.deepEqual(ix.keys,expected.keys);}
}
async function inventory({runner,evidence,action,env}){
 const m=assertFreshManifest(runner.manifest);assert.equal(runner.stage,'abort-'+action);
 assertFreshAbortedCleanupAuthorization({manifest:m,evidence,state:runner.state,env});
 const totals=await runner.reconcile();assert(totals.proofs.some(r=>r.label==='fund'),'Original finalized funding must be independently reconciled.');
 assertFreshAbortedCleanupAuthorization({manifest:m,evidence,state:runner.state,env});
 const mint=new PublicKey(m.mint),wallet=new PublicKey(m.wallet),info=await runner.connection.getAccountInfo(mint,'finalized');
 let tokenProgram=null,ata=null,ataInfo=null,actual=0n,genuine=0n;const history=[];
 if(info){assert(info.owner.equals(TOKEN_PROGRAM_ID)||info.owner.equals(TOKEN_2022_PROGRAM_ID));assert(info.data[44]===m.decimals);tokenProgram=info.owner;ata=getAssociatedTokenAddressSync(mint,wallet,false,tokenProgram);ataInfo=await runner.connection.getAccountInfo(ata,'finalized');if(ataInfo){const a=unpackAccount(ata,ataInfo,tokenProgram);assert(a.owner.equals(wallet)&&a.mint.equals(mint)&&a.isInitialized&&!a.isFrozen&&!a.isNative);actual=a.amount;}}
 for(const row of Object.values(runner.state.wires)){
  if(!['buy:trade','sell:trade','refund'].includes(row.label))continue;
  assert(row.attempted&&row.complete);const tx=await runner.connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await runner.connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];verifyFreshSignedReceipt({wireBase64:row.transactionBase64,signature:row.signature,tx,status});
  if(row.label==='refund'){history.push({label:'refund'});continue;}
  assert(info&&row.quote?.mint===m.mint&&row.quote.trader===m.wallet&&row.quote.tradeBps===100&&row.quote.quoteMint===String(NATIVE_MINT)&&row.quote.side===(row.label==='buy:trade'?'buy':'sell'));
  const app=await verifyAppTradeReferralReceipt({connection:runner.connection,quote:row.quote,signature:row.signature});assert(app?.finalized&&app.balanceDeltaVerified);
  if(row.label==='buy:trade'){
   const message=tx.transaction.message,keys=[...(message.accountKeys||message.staticAccountKeys),...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])],index=keys.findIndex(k=>String(k)===String(ata));assert(index>0);
   const amount=rows=>{assert(Array.isArray(rows));const found=rows.filter(r=>r.accountIndex===index);if(!found.length)return 0n;assert.equal(found.length,1);const r=found[0];assert(r.mint===m.mint&&r.owner===m.wallet&&r.uiTokenAmount.decimals===m.decimals);return units(r.uiTokenAmount.amount);};
   assert.equal(amount(tx.meta.preTokenBalances),0n,'Preexisting inventory cannot be relabeled as genuinely purchased.');const bought=amount(tx.meta.postTokenBalances);assert(bought>0n);genuine+=bought;
  }else{assert(row.cleanup);const proof=await verifyCleanupSellReceipt({row:{...row,...row.cleanup},tx,status,verifyAppFee:(quote,signature)=>verifyAppTradeReferralReceipt({connection:runner.connection,quote,signature})});history.push({label:row.label,proof});}
 }
 assert(Object.values(runner.state.wires).filter(r=>r.label==='buy:trade').length<=1);
 assertFreshAbortedInventory({action,actualTokenRaw:String(actual),genuineTokenRaw:String(genuine),history});
 return{m,mint,wallet,tokenProgram,ata,ataInfo,genuine};
}
export async function sellAbortedFreshPurchasedTokens({runner,evidence,feeOwner,quoteProvider,setupStorage,signWallet,recordTrade,env=process.env}){
 const e=await inventory({runner,evidence,action:'sell',env}),m=e.m;assert(setupStorage?.getItem&&setupStorage?.setItem&&typeof recordTrade==='function');
 const {buildTradeTransaction,submitTrade}=await import('../../pump-trading.js');let latestQuote;const quoted=async input=>{latestQuote=await quoteProvider(input);return latestQuote;},amount=cleanupSellAmount(String(e.genuine),m.decimals);
 const prepared=await buildTradeTransaction({connection:runner.connection,mint:m.mint,user:e.wallet,side:'sell',amount,slippagePercent:1,feeOwner,feeBps:100,tradeReferralQuoteProvider:quoted});runner.provider.sign=signWallet;
 const result=await submitTrade({connection:runner.connection,provider:runner.provider,mint:m.mint,user:e.wallet,side:'sell',amount,slippagePercent:1,feeOwner,feeBps:100,preparedTrade:prepared,tradeReferralQuoteProvider:quoted,setupStorage,onPrepared:async data=>{
  assertFreshAbortedCleanupAuthorization({manifest:m,evidence,state:runner.state,env});const row=runner.state.wires[data.signature];assert(row?.label==='sell:trade'&&latestQuote?.side==='sell'&&latestQuote.mint===m.mint&&latestQuote.trader===m.wallet&&latestQuote.tradeBps===100);row.quote=latestQuote;row.cleanup={wallet:m.wallet,mint:m.mint,ata:String(e.ata),tokenProgram:String(e.tokenProgram),decimals:m.decimals,tokenAmountRaw:String(e.genuine),minimumNetLamports:'1'};await runner.save();await runner.journal.verifyDisk();
 }});
 await runner.waitOriginal(result.signature);const row=runner.state.wires[result.signature],tx=await runner.connection.getTransaction(result.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await runner.connection.getSignatureStatuses([result.signature],{searchTransactionHistory:true})).value?.[0];
 const proof=await verifyCleanupSellReceipt({row:{...row,...row.cleanup},tx,status,verifyAppFee:(quote,signature)=>verifyAppTradeReferralReceipt({connection:runner.connection,quote,signature})});await recordTrade({quoteId:row.quote.id,signature:result.signature});
 return{status:'cleaned-unverified',airdropVerified:false,forensicHash:digest(evidence),sale:proof};
}
export async function refundAbortedFreshWallet({runner,evidence,signWallet,env=process.env}){
 const e=await inventory({runner,evidence,action:'refund',env}),m=e.m;
 const empty=e.ataInfo?verifiedEmptyCleanupAta({info:e.ataInfo,mint:e.mint,wallet:e.wallet,tokenProgram:e.tokenProgram}):null;
 const balance=safe(await runner.connection.getBalance(e.wallet,'finalized')),latest=await runner.connection.getLatestBlockhash('finalized');
 const build=amount=>new Transaction({feePayer:e.wallet,recentBlockhash:latest.blockhash}).add(...(empty?[createCloseAccountInstruction(e.ata,new PublicKey(m.funder),e.wallet,[],e.tokenProgram)]:[]),SystemProgram.transfer({fromPubkey:e.wallet,toPubkey:new PublicKey(m.funder),lamports:Number(amount)}));
 const fee=safe((await runner.connection.getFeeForMessage(build(1n).compileMessage(),'finalized')).value);assert(balance>fee);const refund=balance-fee,tx=build(refund);assert.equal(safe((await runner.connection.getFeeForMessage(tx.compileMessage(),'finalized')).value),fee);runner.provider.sign=signWallet;
 const signed=await runner.provider.signTransaction(tx),row=Object.values(runner.state.wires).find(r=>r.label==='refund');assert(row);row.cleanup={kind:'fresh-aborted-refund-v1',forensicHash:digest(evidence),refundLamports:String(refund),rentLamports:empty?.rentLamports||'0',ata:empty?String(e.ata):null};await runner.save();await runner.journal.verifyDisk();
 assert.equal(await runner.connection.sendRawTransaction(signed.serialize(),{skipPreflight:false,maxRetries:0}),row.signature);await runner.waitOriginal(row.signature);
 const receipt=await runner.connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),status=(await runner.connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];verifyFreshSignedReceipt({wireBase64:row.transactionBase64,signature:row.signature,tx:receipt,status});assert(Buffer.from(receipt.transaction.message.serialize()).equals(tx.serializeMessage()));
 const keys=receipt.transaction.message.accountKeys||receipt.transaction.message.staticAccountKeys,fi=keys.findIndex(k=>String(k)===m.funder);assert(fi>0);const rent=BigInt(empty?.rentLamports||'0');assert.equal(safe(receipt.meta.postBalances[fi])-safe(receipt.meta.preBalances[fi]),refund+rent);assert.equal(safe(receipt.meta.postBalances[0]),0n);assert.equal(safe(receipt.meta.preBalances[0]),refund+safe(receipt.meta.fee));
 if(empty){assert.equal(await runner.connection.getAccountInfo(e.ata,'finalized'),null);const ai=keys.findIndex(k=>String(k)===String(e.ata));assert(ai>0);assert.equal(safe(receipt.meta.preBalances[ai]),rent);assert.equal(safe(receipt.meta.postBalances[ai]),0n);}
 assert.equal(await runner.connection.getBalance(e.wallet,'finalized'),0);
 return{status:'cleaned-unverified',airdropVerified:false,forensicHash:digest(evidence),signature:row.signature,networkFeeLamports:String(receipt.meta.fee),funderCreditLamports:String(refund+rent)};
}
