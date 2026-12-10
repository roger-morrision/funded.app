import assert from'node:assert/strict';import{createHash}from'node:crypto';
import{PublicKey,SystemProgram,Transaction,TransactionInstruction}from'@solana/web3.js';import bs58 from'bs58';
import{SOLANA_GENESIS}from'../solana-network.js';import{deriveFeeRouter}from'../fee-router.js';
import{buildInitializeMintAutomationV3,deriveMintAutomationV3,verifyMintAutomationV3}from'../mint-automation-v3.js';
import{buildV3PolicyDisbursement}from'./v3-policy-builders.mjs';import{v3DisbursementId}from'./v3-disbursement-id.mjs';import{batchWithdrawalId,MAX_RECIPIENT_BATCH}from'./v3-batch-funding.mjs';
import{inspectClaimWalletMessage}from'../launch-wallet-message.js';import{expiryObjectHash,finalizedRewardProgramContext}from'./reward-expiry-attempt.mjs';
const key=v=>new PublicKey(v),address=v=>String(key(v)),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),positive=v=>typeof v==='string'&&/^[1-9]\d*$/.test(v);
const disc=name=>createHash('sha256').update(name).digest().subarray(0,8),digest=b=>createHash('sha256').update(b).digest('hex');
export const X_PREFUND_PHASES=Object.freeze(['automation','vault','funding']);
export function xPrefundingContext({programId,programDataSha256,authority,wallet,mint,creator,initialAuthority=authority,split,recipients,sources}){
 programId=address(programId);authority=address(authority);wallet=address(wallet);mint=address(mint);creator=address(creator);
 assert(hex(programDataSha256)&&new Set([programId,authority,wallet]).size===3&&[authority,wallet].every(k=>PublicKey.isOnCurve(key(k).toBytes())));
 assert(Array.isArray(recipients)&&recipients.length===4&&Array.isArray(sources)&&sources.length>0&&sources.length<=MAX_RECIPIENT_BATCH);
 const members=sources.map(s=>{assert(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s.source)&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s.settlementSignature)&&positive(s.amount)&&hex(s.allocationHash));return{source:s.source,settlementSignature:s.settlementSignature,amount:s.amount,allocationHash:s.allocationHash};}).sort((a,b)=>a.source.localeCompare(b.source));
 assert(new Set(members.map(s=>s.source)).size===members.length);const amountLamports=String(members.reduce((s,r)=>s+BigInt(r.amount),0n));
 assert(BigInt(amountLamports)<=0xffffffffffffffffn);const fundingId=members.length===1?v3DisbursementId('creator-reward',members[0].settlementSignature):batchWithdrawalId('creator-reward',members.map(s=>s.settlementSignature));
 const recipient=String(PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key(authority).toBuffer(),key(mint).toBuffer()],key(programId))[0]);
 const normalizedSplit=structuredClone(split||{}),payout=buildV3PolicyDisbursement({programId,mint,authority,creator,withdrawalId:fundingId,category:0,beneficiary:1,amount:BigInt(amountLamports),holderAmount:0n,recipient,split:normalizedSplit,auto:true});
 const normalizedRecipients=recipients.map(address);buildInitializeMintAutomationV3({programId,mint,authority,creator,policy:payout.policy.address,recipients:normalizedRecipients,cluster:'devnet'});
 const value={version:1,schema:'x-unfunded-wallet-fee-context-v1',cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,programId,programDataSha256,authority,wallet,fundingVerified:false,
  intent:{mint,creator,initialAuthority:address(initialAuthority),split:normalizedSplit,recipients:normalizedRecipients,sources:members,amountLamports,fundingId:fundingId.toString('hex'),recipient,sourceVault:String(payout.vault),withdrawal:String(payout.withdrawal),policy:String(payout.policy.address)}};
 return{...value,hash:expiryObjectHash(value)};
}
export function assertXPrefundingContext(context){assert(context?.schema==='x-unfunded-wallet-fee-context-v1'&&context.fundingVerified===false);assert.deepEqual(xPrefundingContext({...context,...context.intent}),context,'Unfunded X source or payer context differs.');return context;}
export function xPrefundingStageTransaction({context,phase,blockhash}){
 const c=assertXPrefundingContext(context),i=c.intent,program=key(c.programId),operator=key(c.authority);let instruction;
 if(phase==='automation')instruction=buildInitializeMintAutomationV3({programId:program,mint:i.mint,authority:operator,creator:i.creator,policy:i.policy,recipients:i.recipients,cluster:'devnet'}).instruction;
 else if(phase==='vault')instruction=new TransactionInstruction({programId:program,keys:[{pubkey:operator,isSigner:true,isWritable:true},{pubkey:key(i.mint),isSigner:false,isWritable:false},{pubkey:key(i.recipient),isSigner:false,isWritable:true},{pubkey:deriveFeeRouter(program).address,isSigner:false,isWritable:false},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}],data:disc('global:initialize_reward_vault')});
 else{assert(phase==='funding');instruction=buildV3PolicyDisbursement({programId:program,mint:i.mint,authority:operator,creator:i.creator,withdrawalId:Buffer.from(i.fundingId,'hex'),category:0,beneficiary:1,amount:BigInt(i.amountLamports),holderAmount:0n,recipient:i.recipient,split:i.split,auto:true}).instruction;}
 return new Transaction({feePayer:key(c.wallet),recentBlockhash:blockhash||c.programId}).add(instruction);
}
export function inspectXPrefundingStage(transaction,{context}){
 assertXPrefundingContext(context);assert(!transaction.feePayer||String(transaction.feePayer)===context.wallet,'X pre-funding fee payer must be the receiving wallet.');
 const tx=new Transaction({feePayer:key(context.wallet),recentBlockhash:transaction.recentBlockhash||context.programId}).add(...transaction.instructions);
 for(const phase of X_PREFUND_PHASES){const expected=xPrefundingStageTransaction({context,phase,blockhash:tx.recentBlockhash});if(inspectClaimWalletMessage(expected.serializeMessage(),tx.serializeMessage()).ok)return{phase,expected,rentSize:{automation:233,vault:73,funding:121}[phase]};}
 throw Error('X pre-funding transaction differs from exact setup/funding instructions.');
}
export function requireXPrefundingOriginal(attempt,{context}){
 assert(attempt?.version===1&&attempt.schema==='x-recipient-wallet-original-v1'&&attempt.contextHash===context.hash&&X_PREFUND_PHASES.includes(attempt.phase)
  &&typeof attempt.transactionBase64==='string'&&attempt.transactionBase64.length<=1644&&Number.isSafeInteger(attempt.lastValidBlockHeight)&&attempt.lastValidBlockHeight>0
  &&Number.isSafeInteger(attempt.feeLamports)&&attempt.feeLamports>=10000&&attempt.feeLamports<=5010000&&Number.isSafeInteger(attempt.rentLamports)&&attempt.rentLamports>0);
 const bytes=Buffer.from(attempt.transactionBase64,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===attempt.transactionBase64);
 const transaction=Transaction.from(bytes),stage=inspectXPrefundingStage(transaction,{context}),signature=bs58.encode(transaction.signature),message=transaction.serializeMessage();
 assert(stage.phase===attempt.phase&&transaction.recentBlockhash===attempt.blockhash&&transaction.verifySignatures()&&transaction.signatures.length===2
  &&String(transaction.signatures[0].publicKey)===context.wallet&&String(transaction.signatures[1].publicKey)===context.authority);
 if(attempt.signature!==undefined)assert.equal(signature,attempt.signature);if(attempt.messageHash!==undefined)assert.equal(digest(message),attempt.messageHash);
 return{...stage,transaction,signature,message};
}
export function xPrefundingTarget(context,phase){const i=context.intent;return key(phase==='automation'?deriveMintAutomationV3(context.programId,i.mint):phase==='vault'?i.recipient:i.withdrawal);}
export function verifyXPrefundingAccount(info,{context,phase}){
 if(!info)return false;const c=assertXPrefundingContext(context),i=c.intent;if(!info.owner?.equals(key(c.programId))||info.executable!==false)return false;
 if(phase==='automation')return verifyMintAutomationV3(info,{programId:c.programId,mint:i.mint,creator:i.creator,policy:i.policy,recipients:i.recipients});
 const data=Buffer.from(info.data||[]);if(phase==='vault'){const[,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key(c.authority).toBuffer(),key(i.mint).toBuffer()],key(c.programId));return data.length===73&&data.subarray(0,8).equals(disc('account:RewardVault'))&&data.subarray(8,40).equals(key(c.authority).toBuffer())&&data.subarray(40,72).equals(key(i.mint).toBuffer())&&data[72]===bump;}
 assert(phase==='funding');return data.length===121&&data.subarray(0,8).equals(disc('account:MintWithdrawalV3'))&&data.subarray(8,40).equals(Buffer.from(i.fundingId,'hex'))&&data.subarray(40,72).equals(key(i.mint).toBuffer())&&data[72]===0&&data.subarray(73,105).equals(key(i.recipient).toBuffer())&&data.readBigUInt64LE(105)===BigInt(i.amountLamports);
}
export async function verifyXPrefundingReceipt({connection,context,attempt,loadFunding}){
 const c=assertXPrefundingContext(context),i=c.intent,original=requireXPrefundingOriginal(attempt,{context:c}),statuses=await connection.getSignatureStatuses([original.signature],{searchTransactionHistory:true}),status=statuses?.value?.[0];
 if(!status||status.confirmationStatus!=='finalized')return null;const receipt=await connection.getTransaction(original.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});if(!receipt)return null;
 assert(Number.isSafeInteger(receipt.slot)&&receipt.slot>0&&status.slot===receipt.slot&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=receipt.slot);
 const message=receipt.transaction?.message,keys=message?.accountKeys,meta=receipt.meta;assert(Array.isArray(keys)&&Buffer.from(message.serialize()).equals(original.message)&&receipt.transaction.signatures.length===2&&receipt.transaction.signatures.every((s,index)=>s===bs58.encode(original.transaction.signatures[index].signature)));
 assert(meta&&expiryObjectHash(status.err)===expiryObjectHash(meta.err)&&meta.fee===attempt.feeLamports&&meta.preBalances?.length===keys.length&&meta.postBalances?.length===keys.length&&[...meta.preBalances,...meta.postBalances].every(n=>Number.isSafeInteger(n)&&n>=0));
 const target=xPrefundingTarget(c,attempt.phase),expected=new Map(keys.map(k=>[String(k),0n])),add=(address,n)=>{const s=String(address);assert(expected.has(s));expected.set(s,expected.get(s)+n);},failed=meta.err!==null;add(c.wallet,-BigInt(meta.fee));
 if(!failed){add(c.authority,-BigInt(attempt.rentLamports));add(target,BigInt(attempt.rentLamports));const at=keys.findIndex(k=>k.equals(target));assert(at>=0&&meta.preBalances[at]===0&&meta.postBalances[at]===attempt.rentLamports);
  if(attempt.phase==='funding'){add(i.sourceVault,-BigInt(i.amountLamports));add(i.recipient,BigInt(i.amountLamports));}}
 assert(keys.every((k,index)=>BigInt(meta.postBalances[index])-BigInt(meta.preBalances[index])===expected.get(String(k))),'X pre-funding network fee/rent/principal accounting differs.');
 const code=await finalizedRewardProgramContext({connection,cluster:c.cluster,programId:c.programId,expectedProgramDataSha256:c.programDataSha256,transactionSlot:receipt.slot});
 const proof={version:1,schema:'x-unfunded-wallet-fee-proof-v1',contextHash:c.hash,phase:attempt.phase,signature:original.signature,finalized:true,transactionSlot:receipt.slot,programDataContextSlot:code.programDataContextSlot,feePayer:c.wallet,feeLamports:meta.fee,authorityAccountRentLamports:failed?'0':String(attempt.rentLamports),failed,error:structuredClone(meta.err),balanceDeltaVerified:true,originalOnly:true,fundingVerified:!failed&&attempt.phase==='funding'};
 if(failed)return proof;const account=await connection.getAccountInfoAndContext(target,{commitment:'finalized',minContextSlot:code.programDataContextSlot});assert(Number.isSafeInteger(account.context?.slot)&&account.context.slot>=code.programDataContextSlot&&verifyXPrefundingAccount(account.value,{context:c,phase:attempt.phase}),'X pre-funding initialized account differs.');
 if(attempt.phase==='funding'){assert(typeof loadFunding==='function');const funded=await loadFunding({connection,signature:original.signature,transaction:receipt,programId:c.programId,cluster:c.cluster,mint:i.mint,authority:c.authority,creator:i.creator,initialAuthority:i.initialAuthority,withdrawalId:Buffer.from(i.fundingId,'hex'),category:0,amount:BigInt(i.amountLamports),recipient:i.recipient,split:i.split,protectedPolicy:true,beneficiary:1,holderAmount:0n});assert(funded?.balanceDeltaVerified===true&&funded.signature===original.signature&&funded.amount===i.amountLamports&&funded.feePayer===c.wallet&&funded.feeLamports===meta.fee&&funded.cluster==='devnet'&&funded.genesisHash===c.genesisHash&&funded.programId===c.programId&&funded.mint===i.mint&&funded.recipient===i.recipient&&funded.category===0&&funded.withdrawal===i.withdrawal);proof.funded=structuredClone(funded);}
 return{...proof,accountContextSlot:account.context.slot};
}
