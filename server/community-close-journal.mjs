import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';
import assert from 'node:assert/strict';import {isDeepStrictEqual} from 'node:util';import {PublicKey,MessageV0,TransactionMessage,VersionedTransaction} from '@solana/web3.js';import {unpackMint,unpackAccount,getExtensionTypes,getAccountTypeOfMintType,getAccountLen,ExtensionType,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';import nacl from 'tweetnacl';
import {executeCommunityJournal} from './community-execution-journal.mjs';import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {readProgramDataEvidence,DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';import {boundedCommunityDebit} from './community-payer-reservations.mjs';import {enforceCommunityMintBudget,bindCommunityMintMaximum} from './community-mint-budget.mjs';
import {readCommunityCloseState,communityCloseIntent,closeInstructions,requireCommunityCloseMessage,requireCommunityCloseWire,requireCommunityCloseLifetime,verifyCommunityClose} from './community-close-proof.mjs';
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),BUCKET='communityExecutions';
import {requireGenerationFinancialBoundary,generationBoundaryHash} from './devnet-generation-financial-boundary.mjs';
function closeStore(store,key){
 assert(typeof store?.read==='function'&&typeof store?.update==='function','Close requires the production durable execution store.');
 const valid=state=>{assert(plain(state)&&(!Object.hasOwn(state,BUCKET)||plain(state[BUCKET])),'Close execution map is corrupt.');assert(!Object.hasOwn(state[BUCKET]||{},key)||plain(state[BUCKET][key]),'Saved close row is corrupt.');return state;};
 return{read:async()=>valid(await store.read()),update:fn=>store.update(async state=>{valid(state);const result=await fn(state);valid(state);return result;})};
}
export async function journalCommunityClose(options) {
  refuseSelectedLegacySigner();
  let {connection,ledger,store,record,programId,authority,approvedHash,programEvidence=readProgramDataEvidence,now=()=>Math.floor(Date.now()/1000),generation}=options;
 record=structuredClone(record);
 assert(/^[a-f0-9]{64}$/.test(approvedHash||''),'Reviewed community program bytes are required.');const genesis=await connection.getGenesisHash();refuseSelectedLegacySigner();assert.equal(genesis,DEVNET_GENESIS_HASH);
 const key=`community:${record.mint}:close`,durable=closeStore(store,key),initial=await durable.read();
 const boundary=(phase,intent,extra={})=>requireGenerationFinancialBoundary({generation,store,mint:record.mint,operation:'community',intentId:key,intentHash:allocationAuditHash(intent),phase,...extra});
 if(!initial[BUCKET]?.[key]?.signature&&!record.closingSignature)await boundary('acquire',{mint:record.mint,programId,approvedHash,root:record.manifest?.root});
 const program=await programEvidence(connection,new PublicKey(programId),{cluster:'devnet'});assert(program.account?.executable&&program.sha256===approvedHash,'Close program differs from reviewed bytes.');
 const current=await readCommunityCloseState({connection,record,programId,authority:authority.publicKey});assert(now()>=current.decoded.expiresAt,'Community close cannot alter the original expiry.');
 const intent=communityCloseIntent({record,programId,approvedHash,authority:authority.publicKey,...current}),saved=initial[BUCKET]?.[key];
 if(saved)assert(saved.intentHash===allocationAuditHash(intent)&&isDeepStrictEqual(saved.intent,intent),'Saved close identity changed.');
 if(record.closingSignature&&saved?.signature)assert.equal(record.closingSignature,saved.signature,'Legacy and execution close originals conflict.');
 const verify=async row=>{if(row.signedTransaction)requireCommunityCloseWire(row,intent);const proof=await verifyCommunityClose({connection,signature:row.signature,intent,record});if(proof){requireCommunityCloseLifetime(row,VersionedTransaction.deserialize(Buffer.from(proof.transactionBase64,'base64')).message);const {transactionBase64,...receipt}=proof;return receipt;}return null;};
 let existing=saved;
 if(!saved?.signature&&(record.closingSignature||current.decoded.closed)){
  let signature=record.closingSignature,proof;
  if(signature)proof=await verifyCommunityClose({connection,signature,intent,record});
  else if(typeof connection.getSignaturesForAddress==='function')for(const row of await connection.getSignaturesForAddress(current.drop,{limit:30},'finalized')){
   if(row.err)continue;try{const found=await verifyCommunityClose({connection,signature:row.signature,intent,record});if(found){signature=row.signature;proof=found;break;}}catch{/* Other instructions are not close receipts. */}
  }
  if(!proof)return{status:'reconciliation-pending',signature:signature||null,closed:current.decoded.closed};
  // This measured finalized cost is historical reconciliation, never a claim
  // that this original had a pre-broadcast journal, quote or signing lifetime.
  const quote={...boundedCommunityDebit(Number(proof.feeLamports),String(BigInt(proof.payerDebitLamports)-BigInt(proof.feeLamports)),`historical-close:${signature}`),origin:'finalized-receipt-reconciliation'};
  await durable.update(state=>{assert(!state[BUCKET]?.[key]?.signature,'Close original changed during historical reconciliation.');enforceCommunityMintBudget({state,key,intent,total:BigInt(quote.totalLamports),now:Date.now()});
   const row={key,intent:structuredClone(intent),intentHash:allocationAuditHash(intent),status:'verification-pending',signedTransaction:proof.transactionBase64,
    reconciliationOrigin:'legacy-finalized-close-receipt',journaledBeforeBroadcast:false};bindCommunityMintMaximum(row,quote);row.signature=signature;(state[BUCKET]||={})[key]=row;});
  existing=(await durable.read())[BUCKET][key];
 }
 const checkCurrent=async()=>{
  const fresh=await readCommunityCloseState({connection,record,programId,authority:authority.publicKey});assert(!fresh.decoded.closed&&now()>=fresh.decoded.expiresAt,'Close is not a fresh expired open drop.');
  assert.deepEqual(communityCloseIntent({record,programId,approvedHash,authority:authority.publicKey,...fresh}),intent,'Close frozen owner or amount changed.');
  const mint=unpackMint(new PublicKey(record.mint),fresh.mintInfo,new PublicKey(record.tokenProgram)),remainder=await connection.getAccountInfo(new PublicKey(intent.remainderToken),'finalized');
  assert(mint.isInitialized,'Close mint is not initialized.');const source=unpackAccount(new PublicKey(intent.sourceToken),await connection.getAccountInfo(new PublicKey(intent.sourceToken),'finalized'),new PublicKey(record.tokenProgram));
  assert(source.mint.equals(new PublicKey(record.mint))&&source.owner.equals(new PublicKey(intent.drop))&&!source.isFrozen&&source.amount===BigInt(intent.unclaimedBaseUnits),'Close source token account differs from the frozen remainder.');
  if(remainder){const account=unpackAccount(new PublicKey(intent.remainderToken),remainder,new PublicKey(record.tokenProgram));assert(account.mint.equals(new PublicKey(record.mint))&&account.owner.equals(new PublicKey(intent.remainderOwner))&&!account.isFrozen);}
  const extensions=getExtensionTypes(mint.tlvData).map(getAccountTypeOfMintType).filter(t=>t!==ExtensionType.Uninitialized);if(new PublicKey(record.tokenProgram).equals(TOKEN_2022_PROGRAM_ID))extensions.push(ExtensionType.ImmutableOwner);
  return remainder?0:await connection.getMinimumBalanceForRentExemption(getAccountLen([...new Set(extensions)]),'finalized');
 };
 const unsigned=async(tx,maximum)=>{
  requireCommunityCloseMessage(tx.message,intent);const rent=await checkCurrent();assert(Number.isSafeInteger(rent)&&rent>=0);
  const [fee,balance]=await Promise.all([connection.getFeeForMessage(tx.message,'finalized'),connection.getBalance(new PublicKey(intent.authority),'finalized')]);
  assert(Number.isSafeInteger(fee?.value)&&fee.value>0&&fee.value<=100000&&Number.isSafeInteger(balance)&&balance>=0);const cap=BigInt(maximum??String(rent+fee.value));assert(BigInt(rent+fee.value)<=cap);
  const sim=await connection.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed',accounts:{encoding:'base64',addresses:[intent.authority]}}),after=sim.value?.accounts?.[0]?.lamports;
  assert(sim.value?.err===null&&Number.isSafeInteger(after)&&after>=3000000000&&after<=balance&&BigInt(balance-after)<=cap,'Unsigned close breaches its fee/rent bound or protected reserve.');return String(rent);
 };
 const guardedAuthority={publicKey:authority.publicKey,remoteSign:async(bytes,version)=>{assert.equal(version,'v0');const tx=new VersionedTransaction(MessageV0.deserialize(bytes));
  const row=(await durable.read())[BUCKET][key];assert(!row.signature&&row.debitReservation,'Close requires a committed pre-sign reservation.');await unsigned(tx,row.debitReservation.totalLamports);
  await boundary('sign',intent,{messageHash:generationBoundaryHash(bytes)});
  refuseSelectedLegacySigner();
  if(typeof authority.remoteSign==='function')return authority.remoteSign(bytes,version);return nacl.sign.detached(bytes,authority.secretKey);}};
 const guarded=new Proxy(connection,{get(target,name){if(name==='sendRawTransaction')return async(bytes,options)=>{
  const row=(await durable.read())[BUCKET][key],tx=requireCommunityCloseWire(row,intent);assert.equal(Buffer.from(bytes).toString('base64'),row.signedTransaction);await unsigned(tx,row.debitReservation?.totalLamports);
  await ledger.transaction(state=>{const r=state.communityDrops?.[record.mint];assert(r&&r.manifest.root===record.manifest.root&&r.manifest.expiresAt===intent.expiresAt);assert(!r.closingSignature||r.closingSignature===row.signature);Object.assign(r,{closingSignature:row.signature,closeSubmittedAt:new Date().toISOString(),unclaimedBaseUnits:intent.unclaimedBaseUnits});});
  assert.equal((await ledger.read()).communityDrops?.[record.mint]?.closingSignature,row.signature,'Close signature did not survive persistence.');await boundary('send',intent,{messageHash:generationBoundaryHash(tx.message.serialize()),wireHash:generationBoundaryHash(Buffer.from(bytes))});refuseSelectedLegacySigner();return target.sendRawTransaction(bytes,options);};const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
 const result=await executeCommunityJournal({store,connection:guarded,key,intent,authority:guardedAuthority,reconcileOnly:Boolean(existing?.signature),prove:verify,generation,prepare:async()=>{
  const latest=await connection.getLatestBlockhash('finalized');assert(Number.isSafeInteger(latest.lastValidBlockHeight)&&latest.lastValidBlockHeight>0);
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:latest.blockhash,instructions:closeInstructions(intent)}).compileToV0Message());
  const rent=await unsigned(tx);return{transaction:tx,lastValidBlockHeight:latest.lastValidBlockHeight,estimatedRentLamports:rent,
   evidence:{kind:'community-close-v1',intentHash:allocationAuditHash(intent),journaledBeforeBroadcast:true}};}});
 if(result.status==='finalized')await ledger.transaction(state=>{const r=state.communityDrops?.[record.mint];assert(!r.closingSignature||r.closingSignature===result.signature);Object.assign(r,{closingSignature:result.signature,closedObservedAt:new Date().toISOString(),unclaimedBaseUnits:intent.unclaimedBaseUnits});});
 return result;
}
