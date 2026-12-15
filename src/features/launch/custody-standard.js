import {VersionedTransaction,PublicKey} from '@solana/web3.js';
import {Buffer} from 'buffer';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {beginLaunchMintAttempt} from '../../../launch-mint-attempts.js';
import {freshLaunchReview} from '../../../launch-review.js';
import {launchPolicyStatement} from '../../../launch-policy-auth.js';
import {SOLANA_GENESIS} from '../../../solana-network.js';
import {buildCustodyStandardTransaction,reviewedStandardDeveloperBuy} from './custody-standard-build.js';
import {finishLaunchRegistration} from './registration.js';
import {inspectCustodyStandardOriginal} from './custody-standard-inspection.js';

const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const requireValue=(value,message)=>{if(!value)throw Error(message);};
const amount=v=>{requireValue(typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v),'The native launch cost is unavailable.');return BigInt(v);};
const pending=()=>Error('The original launch is pending verification. Recover this coin before starting another launch.');
const key=mint=>'funded.custody-standard.'+mint;
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
const encode=tx=>Buffer.from(tx.serialize()).toString('base64');
function retained(storage,mint){
 let raw=storage.getItem(key(mint));
 return {read(){return JSON.parse(raw||'null');},assert(){requireValue(storage.getItem(key(mint))===raw,'The saved launch changed. Recover its original receipt.');},
  save(row){this.assert();const next=JSON.stringify(row);storage.setItem(key(mint),next);requireValue(storage.getItem(key(mint))===next,'Launch recovery could not be saved. No further transaction will be sent.');raw=next;},
  remove(){this.assert();storage.removeItem(key(mint));}};
}
function client(app,{session,storage,onStatus=message=>app.setLaunchStatus(message)}){
 const current=()=>app.assertWalletSessionCurrent(session);
 return {current,onStatus,async call(action,body,{late=false}={}){
  if(!late)current();
  const result=await app.apiRequest('/api/custody/standard-launch/'+action,{method:'POST',body,credentials:'same-origin',redirect:'error'});
  if(!late)current();requireValue(result?.available===true&&result.data,'The private launch service requires original receipt recovery.');return result.data;
 }};
}
// The original mint secret stays in this page's existing in-memory attempt.
// A reload may archive a signed wire or retire an expired unsigned preparation,
// but cannot create a replacement key or sign a new message.
const attempts=new Map();
function matchReceipt(result,row){
 requireValue(result.mint===row.mint&&result.preparationId===row.preparationId&&result.messageHash===row.messageHash
  &&result.originalOnly===true&&result.financialAdmission===false,'The original private launch receipt could not be matched.');
}
function checkOriginal(result,row){
 matchReceipt(result,row);
 requireValue(typeof result.signature==='string'&&result.signature.length<=88&&bs58.decode(result.signature).length===64
  &&result.signature===row.signature&&['wallet-archived','submitted','uncertain','finalized','failed'].includes(result.status),
  'The original private launch receipt could not be matched.');
 return result;
}
function checkPrepared(prepared,row){
 const {request,reviewedCost,estimate}=row.retry;
 requireValue(prepared.schemaVersion===1&&prepared.kind==='protected-v3-launch-wallet'&&prepared.status==='prepared'&&prepared.originalOnly===true
  &&prepared.financialAdmission===false&&prepared.platformEconomicsApproved===false&&hex(prepared.preparationId)
  &&prepared.preparationId===row.preparationId&&prepared.messageHash===row.messageHash
  &&JSON.stringify(prepared.walletSigners)===JSON.stringify([row.creatorWallet,row.mint])&&prepared.unsignedTransactionBase64===request.transactionBase64,
  'The private preparation differs from the reviewed launch.');
 requireValue(amount(prepared.economics?.creatorDebitLamports)<=amount(reviewedCost.budget)
  &&amount(prepared.economics.networkFeeLamports)<=amount(reviewedCost.networkFee)
  &&prepared.economics.treasuryCreditLamports===estimate.amountLamports,'Native launch costs exceed the reviewed budget. Refresh the estimate.');
}
function ensureFresh({reviewedCost,estimate,quoteExpiresAt}){
 const now=Date.now();
 requireValue(freshLaunchReview(reviewedCost,now)&&Date.parse(estimate.expiresAt)>now&&Date.parse(quoteExpiresAt)>now+10000,
  'Launch review or service fees expired. Refresh the estimate before signing.');
}
const sol=value=>{const digits=amount(value).toString().padStart(10,'0');return digits.slice(0,-9)+'.'+digits.slice(-9);};
function requireSignatures(tx,row,message){
 requireValue(tx.message.header.numRequiredSignatures===2&&tx.signatures.length===2
  &&String(tx.message.staticAccountKeys[0])===row.creatorWallet&&String(tx.message.staticAccountKeys[1])===row.mint
  &&bs58.encode(tx.signatures[0])===row.signature
  &&tx.signatures.every((signature,i)=>nacl.sign.detached.verify(message,signature,tx.message.staticAccountKeys[i].toBytes())),
  'Both original launch signatures are required.');
}
async function archive(c,state,row,saveFirst=false){
 let storageError;
 if(saveFirst){try{state.save(row);}catch(error){storageError=error;}}
 const archived=await c.call('archive',{mint:row.mint,preparationId:row.preparationId,walletTransactionBase64:row.signedTransactionBase64},{late:true});
 requireValue(archived.preparationId===row.preparationId&&archived.messageHash===row.messageHash&&archived.originalOnly===true
  &&archived.financialAdmission===false&&['wallet-archived','recovery-only'].includes(archived.status)
  &&JSON.stringify(archived.walletSigners)===JSON.stringify([row.creatorWallet,row.mint]),'The signed original archive could not be matched.');
 if(storageError)throw storageError;
 delete row.signedTransactionBase64;row.status=archived.status;state.save(row);c.current();state.assert();
}
async function approve(app,session,c,state,row,entry){
 const {mint,journalId,lastValidBlockHeight,retry}=row;
 const tx=VersionedTransaction.deserialize(Buffer.from(retry.request.transactionBase64,'base64')),message=tx.message.serialize();
 requireValue(await hash(message)===row.messageHash&&String(entry.attempt.mint.publicKey)===mint,'The original launch message changed.');
 c.current();state.assert();
 app.recordLaunchEvent(journalId,{state:'awaiting-approval',step:'custody-standard',mint,lastValidBlockHeight});
 c.onStatus('Approve the reviewed Standard launch in your wallet.');
 tx.fundedLaunchSigning={localSignerPublicKeys:[mint]};tx.fundedLastValidBlockHeight=lastValidBlockHeight;
 tx.fundedLaunchSummary={...retry.summary};c.current();state.assert();ensureFresh(retry);
 const reply=await session.provider.signTransaction(tx);
 const signed=VersionedTransaction.deserialize(reply.serialize());
 requireValue(Buffer.from(signed.message.serialize()).equals(Buffer.from(message))&&signed.message.header.numRequiredSignatures===2
  &&String(signed.message.staticAccountKeys[0])===session.address&&String(signed.message.staticAccountKeys[1])===mint
  &&nacl.sign.detached.verify(message,signed.signatures[0],new PublicKey(session.address).toBytes()),'The wallet changed the reviewed launch transaction.');
 signed.sign([entry.attempt.mint]);
 const signature=bs58.encode(signed.signatures[0]);requireSignatures(signed,{...row,signature},message);
 delete row.retry;Object.assign(row,{signature,status:'archiving',signedTransactionBase64:encode(signed)});
 attempts.delete(mint);
 await archive(c,state,row,true);
}
function failedAttempt(app,row,error,entry){
 const {mint,journalId,signature,lastValidBlockHeight}=row;
 error.launchRecovery={mint,signature,step:'custody-standard',broadcastAttempted:Boolean(signature),lastValidBlockHeight};
 try{app.recordLaunchEvent(journalId,{state:'unknown',step:'custody-standard',mint,signature,message:error.message});}catch{/* Keep the original failure and private archive. */}
 if(!entry)return;
 if(signature)entry.attempt.finish(error);
 else entry.busy=false;
}
function ready(config,row){
 requireValue(config?.ready===true&&config.standardLaunch===true&&config.cluster==='devnet'
  &&JSON.stringify(config.generationAdmission)===JSON.stringify(row.generationAdmission),pending().message);
}
async function submitArchived(app,c,state,row){
 requireValue(row.status==='wallet-archived',pending().message);
 c.current();row.status='submitting';state.save(row);
 app.recordLaunchEvent(row.journalId,{state:'broadcasting',step:'custody-standard',mint:row.mint,signature:row.signature});
 c.onStatus('Submitting the archived launch once and checking its original receipt…');state.assert();
 return checkOriginal(await c.call('submit',{mint:row.mint,preparationId:row.preparationId}),row);
}
async function finishOriginal(app,options,state,c){
 const {session,storage,journalId,pollAttempts=20,pollDelayMs=1200,finishRegistration=finishLaunchRegistration}=options;
 let row=state.read();
 if(row.status==='failed')throw Error('The original launch failed on Solana. Keep its receipt for inspection.');
 for(let i=0;row.status!=='finalized'&&i<pollAttempts;i++){
  if(i)await new Promise(resolve=>setTimeout(resolve,pollDelayMs));
  const result=checkOriginal(await c.call('recover',{mint:row.mint,preparationId:row.preparationId}),row);
  row={...row,status:result.status};state.save(row);
  if(row.status==='failed')throw Error('The original launch failed on Solana. Keep its receipt for inspection.');
 }
 requireValue(row.status==='finalized',pending().message);c.current();state.assert();
 app.recordLaunchEvent(journalId,{state:'confirmed',step:'custody-standard',mint:row.mint,signature:row.signature});
 app.recordLaunchEvent(journalId,{state:'registration-pending',step:'custody-standard',mint:row.mint,signature:row.signature});
 const policy={...row.registration,signature:row.signature,pumpFeeRoute:{...row.registration.pumpFeeRoute,transaction:row.signature},name:row.name,symbol:row.symbol};
 if(!row.policySignature){
  c.onStatus('Coin confirmed. Approve its launch policy to finish registration. This message does not send SOL.');
  const bytes=new TextEncoder().encode(launchPolicyStatement(policy));
  const signed=await session.provider.signMessage(bytes);c.current();state.assert();
  const signature=signed.signature||signed;
  requireValue(nacl.sign.detached.verify(bytes,signature,new PublicKey(session.address).toBytes()),'The creator policy signature is invalid.');
  row={...row,policySignature:bs58.encode(signature)};state.save(row);
 }
 policy.policySignature=row.policySignature;
 const setup=await c.call('setup',{mint:row.mint,preparationId:row.preparationId,policySignature:row.policySignature});state.assert();
 requireValue(setup.mint===row.mint&&hex(setup.setupId)&&setup.stage==='native-created-setup-pending','The original launch setup could not be matched.');
 policy.rewardVaultSetup={...row.generationAdmission};
 const draftKey='funded.launch.'+row.mint,prior=storage.getItem(draftKey);
 if(prior){
  const saved=JSON.parse(prior);
  requireValue(saved.mint===policy.mint&&saved.creatorWallet===policy.creatorWallet&&saved.signature===policy.signature
   &&saved.policySignature===policy.policySignature&&saved.rewardVaultSetup?.generationIdentityDigest===row.generationAdmission.generationIdentityDigest,'The original launch registration draft changed.');
  Object.assign(policy,saved);
 }else{const serialized=JSON.stringify(policy);storage.setItem(draftKey,serialized);requireValue(storage.getItem(draftKey)===serialized,'Launch registration recovery could not be saved.');}
 c.onStatus('Verifying the original coin and reward vault…');
 const response=await finishRegistration(app,{policy,session,journalId,storage,onStatus:c.onStatus});
 c.current();state.remove();return {policy,record:response.data,response};
}
export async function submitCustodyStandardLaunch(app,options){
 const {session,input,config,reviewedCost,estimate,journalId,storage=globalThis.localStorage,build=buildCustodyStandardTransaction}=options;
 const c=client(app,{...options,storage});c.current();
 requireValue(config?.ready===true&&config.standardLaunch===true&&config.cluster==='devnet'&&config.generationAdmission,'The private Standard launch is unavailable.');
 requireValue(!input.quoteMint&&!input.requiresBurn&&!input.feeShares.solClaimPercent,'Private Standard launch supports SOL without promotion or X allocation.');
 const developer=reviewedStandardDeveloperBuy({input,config,reviewedCost});
 requireValue(typeof session.provider.signMessage==='function'&&typeof session.provider.signTransaction==='function','Wallet transaction and message signing are required.');
 requireValue(estimate?.estimateOnly===true&&estimate.id===null&&estimate.policyHash===config.serviceFees?.hash
  &&estimate.recipient===config.serviceFees.recipient&&estimate.amountLamports===reviewedCost.serviceFeeLamports,'Private launch fees changed. Refresh the reviewed estimate.');
 const attempt=beginLaunchMintAttempt({provider:session.provider,cluster:'devnet',payer:session.address,symbol:input.symbol});
 const mint=String(attempt.mint.publicKey);let state,row,entry;
 try{
  state=retained(storage,mint);
  requireValue(!state.read(),'An original launch already exists. Use its recovery controls.');
  row={version:1,mint,creatorWallet:session.address,name:input.name,symbol:input.symbol,journalId,generationAdmission:config.generationAdmission,status:'preparing',metadataRequested:false};
  state.save(row);app.recordLaunchEvent(journalId,{state:'prepared',step:'custody-standard',mint,payer:session.address,cluster:'devnet',name:input.name,symbol:input.symbol});
  await app.walletSignIn.ensure(session,{interactive:true});c.current();state.assert();
  const metadata=await app.prepareLaunchMetadata({mint,name:input.name,symbol:input.symbol,generationDescriptor:config.generationAdmission,
   onBeforeMetadataPost:()=>{c.current();state.assert();row.metadataRequested=true;state.save(row);},
   signGenerationIntent:bytes=>nacl.sign.detached(bytes,attempt.mint.secretKey)},session);c.current();state.assert();
  requireValue(typeof metadata.preparationId==='string'&&/^[a-f0-9-]{36}$/i.test(metadata.preparationId),'Private metadata preparation is missing.');
  row.metadataPreparationId=metadata.preparationId;state.save(row);
  entry={attempt,provider:session.provider,original:JSON.stringify(row),busy:true};attempts.set(mint,entry);
  const quote=await c.call('quote',{mint});state.assert();
  requireValue(quote.mint===mint&&quote.payer===session.address&&quote.cluster==='devnet'&&quote.genesisHash===SOLANA_GENESIS.devnet
   &&quote.policyHash===estimate.policyHash&&quote.recipient===estimate.recipient&&quote.amountLamports===estimate.amountLamports
   &&/^launch_service_\d+_[a-f0-9]{16}$/.test(quote.id)&&Date.parse(quote.expiresAt)>Date.now()+10000,'Private launch fees changed or expired. Refresh the review.');
  const built=await build({connection:app.connection,session,mint:attempt.mint,input,config,metadata,quote,reviewedCost});c.current();state.assert();
  if(developer)requireValue(built.registration.developerLockSeconds===input.developerLockSeconds&&built.developerBaseUnits===String(developer),'Developer escrow differs from the approved purchase.');
  const transactionBase64=encode(built.transaction),message=built.transaction.message.serialize(),messageHash=await hash(message);
  const request={mint,preparationId:metadata.preparationId,serviceQuoteId:quote.id,transactionBase64,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
  const summary={kind:'launch',stepKind:'launch',mint,tokenName:input.name,tokenSymbol:input.symbol,tokenDecimals:input.decimals,
   ...(developer?{developerBaseUnits:String(developer),developerLockSeconds:input.developerLockSeconds}:{}),reserveTokens:built.reserveTokens,vault:built.reserveVault,expectedSol:sol(built.buyLamports),maximumSol:sol(built.maximumBuyLamports)};
  row={...row,messageHash,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight,
   retry:{request,reviewedCost:{budget:reviewedCost.budget,networkFee:reviewedCost.networkFee,quotedAt:reviewedCost.quotedAt,expiresAt:reviewedCost.expiresAt},
    estimate:{amountLamports:estimate.amountLamports,expiresAt:estimate.expiresAt},quoteExpiresAt:quote.expiresAt,summary}};
  state.save(row);entry.original=JSON.stringify(row);
  const prepared=await c.call('prepare',request);state.assert();
  const original={...row,preparationId:prepared.preparationId,status:'prepared'};
  checkPrepared(prepared,original);row=original;state.save(row);
  entry.original=JSON.stringify(row);
  await approve(app,session,c,state,row,entry);
  ready(config,row);const result=await submitArchived(app,c,state,row);row.status=result.status;state.save(row);
  const completed=await finishOriginal(app,{...options,storage},state,c);attempt.finish();return completed;
 }catch(error){
  if(row&&(row.preparationId||row.metadataPreparationId||error.generationMetadataRequested))failedAttempt(app,row,error,entry);
  else if(row){try{state.remove();}catch{/* Preserve unreadable storage for inspection. */}}
  if(!entry)attempt.finish(error);throw error;
 }
}
export async function resumeCustodyStandardLaunch(app,options){
 const {mint,session,config,storage=globalThis.localStorage}=options,state=retained(storage,mint);let row=state.read();
 requireValue(row?.version===1&&row.mint===mint&&row.creatorWallet===session.address&&row.generationAdmission?.cluster==='devnet',
  'The original private launch recovery is unavailable. Keep its saved receipt.');
 const c=client(app,{...options,storage});c.current();state.assert();
 if(row.metadataRequested===false&&!row.metadataPreparationId&&!row.preparationId&&!row.retry&&!row.signature&&row.status==='preparing'){
  app.recordLaunchEvent(row.journalId,{state:'cancelled',step:'custody-standard',mint,message:'The local draft was cancelled before metadata submission.'});
  state.remove();attempts.get(mint)?.attempt.finish();attempts.delete(mint);return {cancelledUnprepared:true,mint,localOnly:true};
 }
 await app.walletSignIn.ensure(session,{interactive:true});c.current();state.assert();
 if(!row.preparationId){
  const entry=attempts.get(mint);
  requireValue(!entry?.busy&&(!entry||entry.original===JSON.stringify(row)),'The original launch approval changed or is in progress.');
  const inspected=await inspectCustodyStandardOriginal({client:c,state,row,session});
  if(inspected.cancelledUnprepared){
   app.recordLaunchEvent(row.journalId,{state:'cancelled',step:'custody-standard',mint,message:'The absent private preparation was cancelled. No coin transaction was sent.'});
   state.remove();entry?.attempt.finish();attempts.delete(mint);return inspected;
  }
  row=inspected.row;if(entry)entry.original=JSON.stringify(row);
 }
 requireValue(hex(row.preparationId)&&hex(row.messageHash)&&row.registration?.mint===mint
  &&row.registration.creatorWallet===session.address&&row.registration.cluster==='devnet','The original private launch registration is unavailable.');
 const scope={mint,preparationId:row.preparationId};let retried;
 if(row.signedTransactionBase64!==undefined){
  requireValue(row.status==='archiving'&&typeof row.signedTransactionBase64==='string'&&row.signedTransactionBase64.length<=1644,'The original signed outbox changed.');
  const signed=VersionedTransaction.deserialize(Buffer.from(row.signedTransactionBase64,'base64')),message=signed.message.serialize();
  requireValue(encode(signed)===row.signedTransactionBase64&&await hash(message)===row.messageHash,'The original signed launch message changed.');
  requireSignatures(signed,row,message);c.current();state.assert();
  await archive(c,state,row);
 }
 let result=await c.call('recover',scope);state.assert();matchReceipt(result,row);
 if(!row.signature&&row.status==='prepared'&&result.signature===null){
  const entry=attempts.get(mint);
  requireValue(!entry?.busy&&(!entry||entry.original===JSON.stringify(row)),'The original launch approval changed or is in progress.');
  if(result.status==='expired-unsigned'){
   app.recordLaunchEvent(row.journalId,{state:'cancelled',step:'custody-standard',mint,message:'The original unsigned launch expired. No transaction was sent.'});
   state.remove();entry?.attempt.finish();attempts.delete(mint);return {expiredUnsigned:true,mint};
  }
  requireValue(result.status==='prepared'&&entry?.provider===session.provider&&entry&&row.retry,'The original unsigned mint is unavailable. Recover after its blockhash expires.');
  ready(config,row);entry.busy=true;
  try{
   ensureFresh(row.retry);checkPrepared(await c.call('prepare',row.retry.request),row);state.assert();
   await approve(app,session,c,state,row,entry);
   result=await c.call('recover',scope);state.assert();
  }catch(error){failedAttempt(app,row,error,entry);throw error;}
  retried=entry.attempt;retried.finish({launchRecovery:{mint,signature:row.signature,step:'custody-standard',broadcastAttempted:true}});
 }
 if(!row.signature&&row.status==='prepared')row.signature=result.signature;
 checkOriginal(result,row);
 // A stale projection must never roll a consumed marker back to unsent.
 if(result.status==='wallet-archived'&&!['prepared','archiving','wallet-archived','submitting'].includes(row.status))throw pending();
 delete row.retry;row.status=result.status;state.save(row);
 if(result.status==='wallet-archived'){
  ready(config,row);result=await submitArchived(app,c,state,row);row.status=result.status;state.save(row);
 }
 const completed=await finishOriginal(app,{...options,journalId:row.journalId,storage},state,c);
 retried?.finish();return completed;
}
