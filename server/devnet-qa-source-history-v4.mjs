import assert from'node:assert/strict';import{PublicKey,Transaction,TransactionInstruction}from'@solana/web3.js';import{isDeepStrictEqual}from'node:util';
import{createHash}from'node:crypto';import bs58 from'bs58';
import{deriveMintRouterV3}from'../mint-router-v3.js';import{buildNativeCreatorFeeCollectionInstruction}from'./pump-fee-collection.mjs';import{verifyNoFeeCollectionReceipt}from'./v3-no-fee-collection.mjs';
import{loadFinalizedV3PumpCollection}from'./v3-finalized-collection.mjs';import{loadFinalizedV3Settlement}from'./v3-settlement-proof.mjs';import{loadFinalizedV3Buyback}from'./v3-buyback-proof.mjs';import{recordedV3AllocationPlan}from'./v3-allocation-plan.mjs';import{v3BuybackSourceSpent}from'./v3-buyback-orders.mjs';
import{qaSourceFinancialProjectionV4}from'./devnet-qa-source-contract-v4.mjs';import{qaSourceDigest}from'./devnet-qa-source-fence.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';
import {checkHistoryFundingBatch,checkHistoryFundingProof} from './v3-history-funding.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
const supported=new Set(['launch','alert','collections','v3Settlements','v3BuybackOrders','v3MintAutomationInitializations','v3XClaims','v3CreatorRewardFunding','v3CreatorWalletPayout','tickets','actors']);
const sha256=value=>createHash('sha256').update(value).digest('hex');

async function verifyQaNoFeeCollection({state,connection,deployment,mint,launch,signature,row}){
 const router=deriveMintRouterV3(deployment.programId,mint).address;
 assert(row.signature===signature&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)&&bs58.decode(signature).length===64
   &&(row.id===undefined||row.id===signature)&&(row.requestedMint===undefined||row.requestedMint===mint)
   &&row.mint===mint&&row.cluster==='devnet'&&row.scope==='per-mint-v3'&&row.programId===deployment.programId
   &&row.router===String(router)&&launch.creator===row.router&&launch.pumpFeeRoute.router===row.router
   &&row.collectedLamports===0&&row.onchainVerified===false&&row.attribution==='unverified'&&row.claimId==null
   &&Number.isSafeInteger(row.slot)&&row.slot>0&&!Object.hasOwn(state.v3Settlements||{},signature),'Recorded no-fee collection identity differs.');
 const receipt=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
 const message=receipt?.transaction?.message,meta=receipt?.meta;
 assert(meta?.err===null&&verifyNoFeeCollectionReceipt(receipt,signature)?.slot===row.slot
   &&receipt.transaction.signatures.length===1&&message?.version==='legacy'
   &&Number.isSafeInteger(meta.fee)&&meta.fee>0&&meta.fee<=5000&&meta.preBalances.length===message.accountKeys.length
   &&[...meta.preBalances,...meta.postBalances].every(balance=>Number.isSafeInteger(balance)&&balance>=0)
   &&Array.isArray(meta.preTokenBalances)&&isDeepStrictEqual(meta.preTokenBalances,meta.postTokenBalances),'Actual no-fee collection receipt differs.');
 const originalMessage=message.serialize();
 const expected=new Transaction({feePayer:new PublicKey(deployment.keeper),recentBlockhash:message.recentBlockhash})
   .add(await buildNativeCreatorFeeCollectionInstruction(router));
 assert(originalMessage.equals(expected.serializeMessage()),'Actual no-fee collection message differs.');
 const original=Transaction.populate(message,[signature]);
 assert(original.verifySignatures(),'Actual no-fee collection signature differs.');
 assert((row.blockhash===undefined||row.blockhash===message.recentBlockhash)
   &&(row.messageHash===undefined||row.messageHash===sha256(originalMessage)),'Retained no-fee collection message differs.');
 if(row.wireHash!==undefined||row.signedTransaction!==undefined){
  const wire=original.serialize({verifySignatures:false});
  assert((row.wireHash===undefined||row.wireHash===sha256(wire))
    &&(row.signedTransaction===undefined||row.signedTransaction===wire.toString('base64')),'Retained no-fee collection wire differs.');
 }
}
// This adapter returns signatures only. The enclosing history verifier owns
// collection and settlement reproof, the bounded projection and its lifetime.
export async function verifyQaCreatorWalletHistory({projection,connection,deployment,mint,settlementSlots}){
 const {launch,v3CreatorWalletPayout:rows}=projection,{programId,authority}=deployment;
 const state={...projection,launches:{[mint]:launch}},seen=new Set();
 const creator=launch.creatorWallet,split=launch.pumpFeeRoute.protocolSplit;
 for(const [source,row] of Object.entries(rows)){
  const settlement=projection.v3Settlements[source],amount=settlement?.allocationPlan?.creatorDirected?.walletLamports;
  assert(deployment.cluster==='devnet'&&split?.agencyPercent===undefined&&authority!==creator
    &&financialRecordNetwork(row,'devnet',{legacyDevnet:true})&&row.status==='finalized'
    &&row.mint===mint&&row.programId===programId&&row.collectionSignature===source&&!row.residualPlanHash
    &&row.protectedPolicy===true&&row.category===0&&row.beneficiary===0&&row.holderAmount==='0'
    &&row.recipient===creator&&row.balanceDeltaVerified===true&&row.amount===amount&&/^[1-9]\d*$/.test(amount)
    &&Number.isSafeInteger(settlementSlots.get(source))&&row.slot>=settlementSlots.get(source),
    'Selected creator payout lacks its exact finalized allocation.');
  const batch=checkHistoryFundingBatch({state,kind:'creator-wallet',row,cluster:'devnet'});
  const members=row.batch?.sources.map(item=>rows[item.source])||[row];
  if(!batch.first)continue;
  assert(!seen.has(row.signature)&&bs58.decode(row.signature).length===64,'Duplicate or invalid creator payout original.');
  const transaction=await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  const {message,signatures}=transaction.transaction,{meta}=transaction;
  const keys=message.accountKeys.map(String),signers=keys.slice(0,message.header.numRequiredSignatures);
  assert(message.version==='legacy'&&signatures[0]===row.signature&&signatures.length===signers.length
    &&(isDeepStrictEqual(signers,[authority])||isDeepStrictEqual(signers,[creator,authority]))
    &&new Set(keys).size===keys.length&&message.instructions.length===1
    &&Array.isArray(meta.preTokenBalances)&&!meta.preTokenBalances.length
    &&Array.isArray(meta.postTokenBalances)&&!meta.postTokenBalances.length
    &&Number.isSafeInteger(meta.fee)&&meta.fee>0,'Selected creator payout message differs.');
  const original=Transaction.populate(message,signatures);
  assert(original.verifySignatures(),'Selected creator payout signature differs.');
  const wire=original.serialize({verifySignatures:false});
  const withdrawalId=row.batch?Buffer.from(row.batch.withdrawalId,'hex'):v3DisbursementId('creator-wallet',settlement.settlementSignature);
  const total=BigInt(row.batch?.totalAmount??row.amount);
  const proof=await loadFinalizedV3RewardFunding({connection,transaction,signature:row.signature,cluster:'devnet',
    programId,mint,authority,creator,initialAuthority:authority,split,withdrawalId,category:0,amount:total,
    recipient:creator,protectedPolicy:true,beneficiary:0,holderAmount:0n});
  assert(proof?.balanceDeltaVerified&&proof.authorization==='immutable-mint-automation'
    &&proof.amount===String(total),'Native creator withdrawal unavailable.');
  checkHistoryFundingProof(batch.members,proof);
  for(const member of members){
   for(const key of ['slot','feePayer','feeLamports','vault','withdrawal','authorization'])
    assert.equal(member[key],proof[key],'Selected creator payout receipt differs.');
   assert((member.blockhash===undefined||member.blockhash===message.recentBlockhash)
     &&(member.messageHash===undefined||member.messageHash===sha256(message.serialize()))
     &&(member.wireHash===undefined||member.wireHash===sha256(wire))
     &&(member.signedTransaction===undefined||member.signedTransaction===wire.toString('base64')),
     'Retained creator payout wire differs.');
  }
  const withdrawal=keys.indexOf(proof.withdrawal),pre=meta.preBalances,post=meta.postBalances;
  assert(pre[withdrawal]===0&&post[withdrawal]>0&&[...pre,...post].every(n=>Number.isSafeInteger(n)&&n>=0));
  const expected=new Map([[authority,-BigInt(post[withdrawal])],[creator,total],[proof.vault,-total],[proof.withdrawal,BigInt(post[withdrawal])]]);
  assert.equal(expected.size,4);
  expected.set(keys[0],expected.get(keys[0])-BigInt(meta.fee));
  keys.forEach((key,index)=>assert.equal(BigInt(post[index])-BigInt(pre[index]),expected.get(key)??0n,'Creator payout debit or credit differs.'));
  seen.add(row.signature);
 }
 return [...seen];
}

// No injected native verifier: these are the maintained production verifiers.
export async function verifyQaSourceHistory({state,connection,deployment,mint,now=Date.now}){
 state=structuredClone(state);deployment=structuredClone(deployment);const startedAt=now(),p=qaSourceFinancialProjectionV4(state,mint),launch=p.launch,rows=Object.entries(p).filter(([b])=>!['launch','alert'].includes(b));assert(launch?.mint===mint&&launch.cluster==='devnet'&&launch.onchainVerified&&launch.pumpFeeRoute?.scope==='per-mint-v3'&&launch.pumpFeeRoute.verified&&launch.pumpFeeRoute.programId===deployment.programId&&launch.pumpFeeRoute.initialAuthority===deployment.authority,'Selected original launch differs.');assert(launch.pumpFeeRoute.protocolSplit?.agencyPercent===undefined,'Agency source history is unsupported.');
 for(const[b,entries]of rows){assert(supported.has(b)||Object.keys(entries).length===0,'Unsupported selected original proof: '+b);if(b==='v3CreatorRewardFunding')for(const r of Object.values(entries))assert(r.xWalletPreFunding?.context?.intent?.mint===mint,'Unsupported non-X funding original.');if(['tickets','actors'].includes(b))for(const r of Object.values(entries))assert(r.status==='unsigned-refused'&&!r.original,'Prior per-wire original requires explicit joined provenance.');}
 const alert=p.alert;assert(alert===null||['complete','nothing-to-collect','no-fees'].includes(alert.status)||alert.status==='retryable-before-submission'&&alert.transactionSubmitted===false&&!alert.signature,'Existing collection lock is unresolved.');assert(rows.reduce((n,[,r])=>n+Object.keys(r).length,0)<=128,'Historical original proof bound exhausted.');assert(deployment.cluster==='devnet'&&await connection.getGenesisHash()===deployment.genesisHash);
 const signatures=new Set(),settlementSlots=new Map(),split=launch.pumpFeeRoute.protocolSplit;
 assert(financialRecordNetwork(launch,'devnet'),'Selected original launch network differs.');
 for(const settlement of Object.values(p.v3Settlements)){
  assert(financialRecordNetwork(settlement,'devnet',{legacyDevnet:true})
    &&financialRecordNetwork(settlement.allocationPlan,'devnet',{legacyDevnet:true}),'Settlement original network differs.');
 }
 for(const[key,row]of Object.entries(p.collections)){
  assert(financialRecordNetwork(row,'devnet',{legacyDevnet:true}),'Collection or no-fee collection original network differs.');
  if(row.status==='no-fees')await verifyQaNoFeeCollection({state,connection,deployment,mint,launch,signature:key,row});
  else{assert(row.status==='collected'&&row.onchainVerified===true&&row.signature===key&&row.mint===mint&&row.programId===deployment.programId&&row.scope==='per-mint-v3','Collection original identity differs.');const proof=await loadFinalizedV3PumpCollection({connection,signature:key,programId:deployment.programId,mint,launch,cluster:'devnet'});assert(proof?.signature===key&&proof.router===row.router&&proof.claimId.toString('hex')===row.claimId&&proof.expectedLamports===BigInt(row.collectedLamports),'Actual collection original native proof differs.');}
  signatures.add(key);
 }
 for(const[source,row]of Object.entries(p.v3Settlements)){const collection=p.collections[source];assert(collection&&row.status==='finalized'&&row.collectionSignature===source&&row.programId===deployment.programId&&row.approvedHash===deployment.programDataSha256,'Settlement original identity differs.');const proof=await loadFinalizedV3Settlement({connection,signature:row.settlementSignature,programId:deployment.programId,mint,cluster:'devnet',authority:deployment.authority,creator:launch.creatorWallet,claimId:Buffer.from(collection.claimId,'hex'),expectedLamports:BigInt(collection.collectedLamports),split,includePosition:true});assert(proof?.signature===row.settlementSignature&&proof.claimId===collection.claimId&&proof.router===collection.router&&isDeepStrictEqual(proof.categoryLamports,row.categoryLamports),'Actual settlement original native proof differs.');const allocation=recordedV3AllocationPlan({launch,cluster:'devnet',settlement:{...proof,programId:deployment.programId,collectionSignature:source,settlementSignature:row.settlementSignature}});assert(allocation.status==='allocated-not-funded'&&isDeepStrictEqual(allocation,row.allocationPlan),'Immutable settlement allocation differs.');settlementSlots.set(source,proof.slot);signatures.add(row.settlementSignature);}
 for(const signature of await verifyQaCreatorWalletHistory({projection:p,connection,deployment,mint,settlementSlots})){assert(!signatures.has(signature),'Creator payout reuses an existing original.');signatures.add(signature);}
 for(const row of Object.values(p.v3BuybackOrders)){assert(row.status==='finalized'&&row.finalized===true&&row.burnInstructionVerified===true&&row.vaultDebitVerified===true&&row.mint===mint&&row.programId===deployment.programId&&row.approvedHash===deployment.programDataSha256&&['aggregate-collections',undefined].includes(row.sourceKind),'Unsupported or unresolved buyback original.');const pumpBuyInstruction=new TransactionInstruction({programId:new PublicKey(row.pumpProgram),data:Buffer.from(row.pumpData,'base64'),keys:row.pumpKeys.map(k=>({pubkey:new PublicKey(k.pubkey),isSigner:k.isSigner,isWritable:k.isWritable}))}),proof=await loadFinalizedV3Buyback({connection,signature:row.signature,programId:deployment.programId,cluster:'devnet',sourceMint:mint,creator:launch.creatorWallet,initialAuthority:deployment.authority,authority:deployment.authority,baseTokenProgram:row.baseTokenProgram,priceSigner:row.priceSigner,buybackId:Buffer.from(row.buybackId,'hex'),spendableQuoteIn:row.spendableQuoteIn,minBaseAmountOut:row.minBaseAmountOut,maxTotalDebit:row.maxTotalDebit,pumpBuyInstruction,split,curveCreatorVaultRentLamports:row.curveCreatorVaultRentLamports});assert(proof?.signature===row.signature&&proof.finalized===true&&proof.burnInstructionVerified===true&&proof.vaultDebitVerified===true&&proof.spentLamports===row.spentLamports&&proof.burnedBaseUnits===row.burnedBaseUnits,'Actual burn original native proof differs.');signatures.add(row.signature);}
 for(const[source,row]of Object.entries(p.collections)){if(row.status==='no-fees')continue;const settlement=p.v3Settlements[source];assert(settlement?.allocationPlan?.protocol?.buybackLamports!==undefined&&BigInt(settlement.allocationPlan.protocol.buybackLamports)<=v3BuybackSourceSpent(state,source,deployment.programId),'Existing source has an unspent allocation.');}if(alert?.signature)assert(signatures.has(alert.signature),'Collection lock original lacks native proof.');const checkedAt=now();assert(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(checkedAt)&&checkedAt>=startedAt&&checkedAt-startedAt<30000,'Source history proof is stale/ahead.');return{version:4,mint,stateHash:qaSourceDigest(p),startedAt,checkedAt,signatures:[...signatures].sort()};
}
