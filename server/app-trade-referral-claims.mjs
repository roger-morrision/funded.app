import bs58 from 'bs58';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey,SystemProgram,Transaction,TransactionInstruction} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,
 createAssociatedTokenAccountIdempotentInstruction,createTransferCheckedInstruction,getMint} from '@solana/spl-token';
import {assertRpcNetwork} from '../solana-network.js';
import {prepareWalletPaidClaim,walletFeeShortfall,walletFeeShortfallError} from './wallet-paid-claim.mjs';
import {walletClaimAtaRent} from './wallet-claim-ata-rent.mjs';
import {appSignFirst,completeAppFirst,blockhashExpired,remainingBlocks,preparedClaimReplaceable,sendExact,MIN_REMAINING_BLOCKS} from './app-first-claim.mjs';
import {awaitXOriginalLanding} from './x-wallet-rebroadcast.mjs';
const fail=(status,message)=>Object.assign(Error(message),{status});
const address=value=>value?.pubkey?address(value.pubkey):value?.toBase58?.()||String(value);
const visible=payment=>{const {signedTransaction,history,presign,transaction,...publicPayment}=payment;return {...publicPayment,...(history?{history:history.map(visible)}:{}),source:'app-trade-fee',
 payoutSignature:payment.signature,status:payment.status==='paid'?'finalized':payment.status==='pending'?'verification-pending':payment.status};};

// Failed finalized transactions are atomic rollbacks. Keep their immutable signed wire as
// history, then require a new wallet signature before creating another active attempt.
function applyProof(row,proof,at){
 if(proof.status!=='failed-finalized'){Object.assign(row,proof);return row;}
 const {history=[],signature,signedTransaction,blockhash,lastValidBlockHeight,finalized,balanceDeltaVerified,slot,blockTime,status,...base}=row;
 const failed={...row,...proof,failedAt:at};delete failed.history;
 return {...base,status:'claimable',recoverable:true,requiresWalletSignature:true,lastFailedSignature:signature,
  history:[...history,failed]};
}

function entitlement(state,quoteId,level,wallet){
 const receipt=state.appTradeReferralReceipts?.[quoteId],quote=receipt?.quote;
 if(!receipt?.finalized||quote?.cluster!=='devnet')throw fail(409,'A finalized funded trade referral receipt is required.');
 const item=quote.levels?.find(row=>row.level===level&&BigInt(row.amountRaw)>0n);
 if(!item||item.recipient!==wallet)throw fail(403,'This referral entitlement belongs to a different recipient.');
 return {quote,item};
}

export async function tradeReferralClaimInstructions(connection,quote,item,signer,wallet,{selected=false,createDestination}={}){
 const amount=BigInt(item.amountRaw),from=new PublicKey(quote.referralVault),to=new PublicKey(wallet);
 if(!signer?.publicKey?.equals(from)||signer.remoteRole&&signer.remoteRole!=='referral')
  throw fail(503,'The dedicated referral payout signer is unavailable.');
 if(from.equals(to))throw fail(409,'Referral source and recipient must differ.');
 const memo=new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
  keys:[{pubkey:to,isSigner:true,isWritable:false}],data:Buffer.from(`app-trade-referral-claim:${quote.id}:${item.level}`)});
 if(quote.quoteMint===String(NATIVE_MINT))return {instructions:[SystemProgram.transfer({fromPubkey:from,toPubkey:to,lamports:amount}),memo],extraLamports:0n};
 const mint=new PublicKey(quote.quoteMint),account=await connection.getAccountInfo(mint,'finalized');
 if(!account||![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>account.owner.equals(program)))throw fail(503,'Claim quote mint is unavailable.');
 const tokenProgram=account.owner,token=await getMint(connection,mint,'finalized',tokenProgram);
 if(token.decimals!==quote.quoteDecimals||token.tlvData.length)throw fail(409,'Quote mint changed or has unsupported transfer extensions.');
 const source=getAssociatedTokenAddressSync(mint,from,true,tokenProgram),destination=getAssociatedTokenAddressSync(mint,to,true,tokenProgram);
 const destinationInfo=await connection.getAccountInfo(destination,selected?'finalized':'confirmed');
 // Selected wallet approvals with an existing ATA must never carry an
 // instruction capable of debiting rent if that account is closed later.
 const create=!selected||(createDestination??!destinationInfo);
 const extraLamports=destinationInfo?0n:BigInt(await connection.getMinimumBalanceForRentExemption(165,'confirmed'));
 return {instructions:[...(create?[createAssociatedTokenAccountIdempotentInstruction(to,destination,to,mint,tokenProgram)]:[]),
  createTransferCheckedInstruction(source,mint,destination,from,amount,quote.quoteDecimals,[],tokenProgram),memo],extraLamports,
  extraRent:async()=>{const actual=BigInt(await walletClaimAtaRent({connection,mint,owner:to,destination,tokenProgram}));
   return Number(actual>extraLamports?actual-extraLamports:0n);}};
}

// Reconcile the journal's original signature. A successful status without exact asset deltas
// stays pending; it never frees the liability or permits a replacement transaction.
async function payoutProof(connection,payment){
 const [statuses,tx,raw]=await Promise.all([connection.getSignatureStatuses([payment.signature],{searchTransactionHistory:true}),
  connection.getParsedTransaction(payment.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
  connection.getTransaction(payment.signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]);
 const status=statuses?.value?.[0];
 if(status?.confirmationStatus!=='finalized'||!tx||!raw)return null;
 if(tx.transaction?.signatures?.[0]!==payment.signature||tx.slot!==status.slot||!Number.isSafeInteger(tx.slot)||tx.slot<1||raw.slot!==tx.slot)return null;
 const saved=Transaction.from(Buffer.from(payment.signedTransaction,'base64'));
 const signatures=saved.signatures.map(row=>row.signature&&bs58.encode(row.signature));
 if(!saved.verifySignatures()||signatures[0]!==payment.signature||JSON.stringify(signatures)!==JSON.stringify(raw.transaction?.signatures)
  ||JSON.stringify(signatures)!==JSON.stringify(tx.transaction.signatures)
  ||typeof raw.transaction?.message?.serialize!=='function'||!Buffer.from(raw.transaction.message.serialize()).equals(saved.serializeMessage())
  ||JSON.stringify(raw.meta?.err)!==JSON.stringify(tx.meta?.err))return null;
 if(['fee','preBalances','postBalances','preTokenBalances','postTokenBalances'].some(field=>JSON.stringify(raw.meta?.[field])!==JSON.stringify(tx.meta?.[field])))return null;
 if(status.err&&tx.meta?.err)return {status:'failed-finalized',finalized:true,slot:tx.slot,blockTime:tx.blockTime??null,transactionError:tx.meta.err};
 if(status.err||tx.meta?.err!==null)return null;
 const keys=tx.transaction.message.accountKeys,indices=keys.map(address),source=indices.indexOf(payment.source),destination=indices.indexOf(payment.wallet);
 if(JSON.stringify(indices)!==JSON.stringify(saved.compileMessage().accountKeys.map(address)))return null;
 if(indices[0]!==payment.wallet||keys[0]?.signer!==true||keys[source]?.signer!==true)return null;
 const native=payment.quoteMint===String(NATIVE_MINT),amount=BigInt(payment.amountRaw),meta=tx.meta;
 if(native){
  if(!Array.isArray(meta.preBalances)||!Array.isArray(meta.postBalances)||meta.preBalances.length!==keys.length||meta.postBalances.length!==keys.length
   ||![...meta.preBalances,...meta.postBalances,meta.fee].every(value=>Number.isSafeInteger(value)&&value>=0)
   ||source<0||destination<0)return null;
  if(BigInt(meta.preBalances[source])-BigInt(meta.postBalances[source])!==amount
   ||BigInt(meta.postBalances[destination])-BigInt(meta.preBalances[destination])!==amount-BigInt(meta.fee))return null;
 }else{
  let received=0n,debited=0n;
  for(const [rows,sign] of [[meta.preTokenBalances||[],-1n],[meta.postTokenBalances||[],1n]])for(const row of rows){
   if(row.mint!==payment.quoteMint)continue;
   if(row.uiTokenAmount?.decimals!==payment.quoteDecimals||!/^\d+$/.test(row.uiTokenAmount.amount))return null;
   if(row.owner===payment.wallet)received+=sign*BigInt(row.uiTokenAmount.amount);
   if(row.owner===payment.source)debited-=sign*BigInt(row.uiTokenAmount.amount);
  }
  if(received!==amount||debited!==amount)return null;
 }
 return {status:'paid',finalized:true,balanceDeltaVerified:true,slot:tx.slot,blockTime:tx.blockTime};
}

export function createAppTradeReferralClaims({store,connection,cluster,referralSigner,now=Date.now,generation}){
 const rpc=()=>typeof connection==='function'?connection():connection;
 const requireDevnet=()=>{if(cluster!=='devnet')throw fail(503,'App trading-fee referral claims require Devnet.');};
 async function reconcile(client,payment){
  let proof;try{proof=await payoutProof(client,payment);}catch{/* Uncertain RPC retains the original journal. */}
  if(proof){payment=await store.update(state=>{const row=state.appTradeReferralPayments?.[payment.id];
   if(row?.signature!==payment.signature)throw fail(409,'Claim journal changed.');
   return state.appTradeReferralPayments[payment.id]=applyProof(row,proof,new Date(now()).toISOString());});
   return visible(payment);
  }
  // An original that can no longer land and never did goes back to claimable, kept in history.
  const expired=await expireUnsent(client,payment);
  if(expired)return {...visible(expired),status:expired.status==='pending'?'verification-pending':expired.status};
  // Re-broadcasting identical bytes cannot create a second payout.
  await sendExact(client,Buffer.from(payment.signedTransaction,'base64'));
  return {...visible(payment),status:'verification-pending'};
 }
 async function expireUnsent(client,payment){
  if(!await expiredUnsent(client,payment))return null;
  return store.update(state=>{const saved=state.appTradeReferralPayments?.[payment.id];
   if(saved?.signature!==payment.signature||saved.status!=='pending')return saved;
   const {history=[],signature,signedTransaction,blockhash,lastValidBlockHeight,sentAt,status,...base}=saved;
   return state.appTradeReferralPayments[payment.id]={...base,status:'claimable',history:[...history,{signature,blockhash,lastValidBlockHeight,status:'expired-unsent',expiredAt:new Date(now()).toISOString()}]};});
 }
 async function expiredUnsent(client,payment){
  if(typeof payment.blockhash!=='string')return false;
  try{
   const status=(await client.getSignatureStatuses([payment.signature],{searchTransactionHistory:true}))?.value?.[0];
   if(status!==null)return false;
   if(!await blockhashExpired(client,payment.blockhash))return false;
   // Checked again after expiry: a late landing shows up here and is never discarded.
   return (await client.getSignatureStatuses([payment.signature],{searchTransactionHistory:true}))?.value?.[0]===null;
  }catch{return false;}
 }
 // Claim response for the wallet: the prepared transaction already carries the app signature.
 const prepared=(row,quote,item)=>({status:'awaiting-wallet-signature',wallet:row.wallet,recipient:row.wallet,mint:quote.mint,source:'app-trade-fee',
  asset:quote.quoteMint===String(NATIVE_MINT)?'SOL':quote.quoteMint,quoteId:row.quoteId,level:row.level,amountRaw:item.amountRaw,quoteMint:quote.quoteMint,quoteDecimals:quote.quoteDecimals,
  ...(row.recoverable?{recoverable:true,requiresWalletSignature:true,lastFailedSignature:row.lastFailedSignature}:{}),
  authorityPresigned:true,lastValidBlockHeight:row.presign.lastValidBlockHeight,transaction:row.transaction});
 // Checks, simulation and the app signature happen here, before the wallet is asked.
 async function prepare(client,{quote,item,wallet,id,quoteId,level,prior}){
  const signer=await referralSigner(),built=await tradeReferralClaimInstructions(client,quote,item,signer,wallet);
  const shortfall=await walletFeeShortfall({connection:client,wallet,extraLamports:built.extraLamports});
  if(shortfall>0n){const info=walletFeeShortfallError(shortfall);throw Object.assign(Error(info.error),info);}
  const [latest,slot]=await Promise.all([client.getLatestBlockhash('confirmed'),client.getSlot('confirmed')]);
  const tx=Transaction.from(Buffer.from(prepareWalletPaidClaim({instructions:built.instructions,wallet,blockhash:latest.blockhash}),'base64'));
  const signed=await appSignFirst({connection:client,transaction:tx,signers:[signer],slot,lastValidBlockHeight:latest.lastValidBlockHeight});
  return store.update(current=>{
   current.appTradeReferralPayments||={};const row=current.appTradeReferralPayments[id];
   if(row&&!isDeepStrictEqual(row,prior))return row;// Another request prepared or sent it first.
   const saved=entitlement(current,quoteId,level,wallet);if(!isDeepStrictEqual(saved.quote,quote))throw fail(409,'Saved entitlement changed.');
   const {history,recoverable,lastFailedSignature}=prior||{};
   return current.appTradeReferralPayments[id]={id,quoteId,level,wallet,recipient:wallet,mint:quote.mint,asset:quote.quoteMint===String(NATIVE_MINT)?'SOL':quote.quoteMint,
    source:quote.referralVault,amountRaw:item.amountRaw,quoteMint:quote.quoteMint,quoteDecimals:quote.quoteDecimals,status:'awaiting-wallet',
    presign:signed.presign,transaction:signed.transaction,createdAt:new Date(now()).toISOString(),
    ...(history?{history}:{}),...(recoverable?{recoverable,lastFailedSignature}:{})};
  });
 }
 // A prepared claim that landed without reaching this server is recorded from the chain.
 async function adoptLanded(client,row,landed){
  const raw=await client.getTransaction(landed.signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
  const wire=Transaction.populate(raw.transaction.message,raw.transaction.signatures).serialize().toString('base64');
  return store.update(current=>{const saved=current.appTradeReferralPayments?.[row.id];if(!isDeepStrictEqual(saved,row))return saved;
   const {presign,transaction,...base}=row;
   return current.appTradeReferralPayments[row.id]={...base,status:'pending',signature:landed.signature,signedTransaction:wire,blockhash:presign.blockhash,lastValidBlockHeight:presign.lastValidBlockHeight};});
 }
 async function claim({wallet,quoteId,level,walletSignedTransaction}={}){
  requireDevnet();wallet=new PublicKey(wallet).toBase58();level=Number(level);
  if(!Number.isInteger(level)||level<1||level>3)throw fail(400,'Referral level must be from 1 to 3.');
  const client=rpc();await assertRpcNetwork(client,'devnet');
  const state=await store.read(),{quote,item}=entitlement(state,quoteId,level,wallet),id=`${quoteId}:${level}`;
  let row=state.appTradeReferralPayments?.[id];
  if(row&&row.wallet!==wallet)throw fail(403,'Claim recipient changed.');
  if(row?.status==='paid')return visible(row);
  if(row&&['pending','failed-finalized'].includes(row.status)){
   const reconciled=await reconcile(client,row);if(reconciled.status!=='claimable')return reconciled;
   row=(await store.read()).appTradeReferralPayments[id];walletSignedTransaction=undefined;
  }
  if(row?.status==='awaiting-wallet'){
   if(walletSignedTransaction){
    const done=completeAppFirst({signed:walletSignedTransaction,presign:row.presign});
    // Journal and send at once, with no chain read first. An expired original never lands;
    // reconcile returns an expired, never-landed claim to claimable.
    {
     const payment=await store.update(current=>{const saved=current.appTradeReferralPayments?.[id];
      if(saved?.status!=='awaiting-wallet'||saved.presign.messageHash!==done.messageHash)return saved;
      const {presign,transaction,...base}=saved;
      return current.appTradeReferralPayments[id]={...base,status:'pending',signature:done.signature,signedTransaction:done.transactionBase64,
       blockhash:presign.blockhash,lastValidBlockHeight:presign.lastValidBlockHeight,sentAt:new Date(now()).toISOString()};});
     if(payment.status!=='pending'||payment.signature!==done.signature)return payment.status==='paid'?visible(payment):{...visible(payment),status:'verification-pending'};
     await sendExact(client,done.bytes);
     await awaitXOriginalLanding({connection:client,attempt:{...payment,transactionBase64:payment.signedTransaction,transportIntent:true},guard:async()=>{},timeoutMs:30_000});
     return reconcile(client,payment);
    }
   }
   if(await remainingBlocks(client,row.presign)>MIN_REMAINING_BLOCKS)return prepared(row,quote,item);
   const check=await preparedClaimReplaceable(client,row.presign);
   if(check.landed)return reconcile(client,await adoptLanded(client,row,check.landed));
   if(!check.replaceable)throw Object.assign(fail(503,'The last approval for this claim is still settling. Try again in a few seconds.'),{code:'CLAIM_APPROVAL_SETTLING'});
  }else if(walletSignedTransaction)throw fail(409,'This claim has no open approval. Claim again.');
  const fresh=await prepare(client,{quote,item,wallet,id,quoteId,level,prior:row});
  if(fresh.status!=='awaiting-wallet')return fresh.status==='paid'?visible(fresh):{...visible(fresh),status:'verification-pending'};
  return prepared(fresh,quote,item);
 }
 async function claims(wallet){
  wallet=new PublicKey(wallet).toBase58();let state=await store.read();const rows=[];
  const pending=Object.values(state.appTradeReferralPayments||{}).filter(row=>row.wallet===wallet&&['pending','failed-finalized'].includes(row.status));
  if(pending.length&&cluster==='devnet'){
   const client=rpc();await assertRpcNetwork(client,'devnet');
   for(const payment of pending.slice(0,20)){
    let proof;try{proof=await payoutProof(client,payment);}catch{}
    if(proof)await store.update(current=>{const row=current.appTradeReferralPayments?.[payment.id];if(row?.signature===payment.signature)
     current.appTradeReferralPayments[payment.id]=applyProof(row,proof,new Date(now()).toISOString());});
    else if(payment.status==='pending')await expireUnsent(client,payment);
   }
   state=await store.read();
  }
  for(const receipt of Object.values(state.appTradeReferralReceipts||{})){
   if(!receipt?.finalized||receipt.quote?.cluster!=='devnet')continue;
   for(const item of receipt.quote.levels||[])if(item.recipient===wallet&&BigInt(item.amountRaw)>0n){
    const payment=state.appTradeReferralPayments?.[`${receipt.quote.id}:${item.level}`];
    rows.push({quoteId:receipt.quote.id,level:item.level,wallet,recipient:wallet,source:'app-trade-fee',asset:receipt.quote.quoteMint===String(NATIVE_MINT)?'SOL':receipt.quote.quoteMint,
     mint:receipt.quote.mint,trader:receipt.quote.trader,
     feeRaw:receipt.feeRaw||receipt.quote.feeRaw,amountRaw:item.amountRaw,quoteMint:receipt.quote.quoteMint,quoteDecimals:receipt.quote.quoteDecimals,
     ...(receipt.quote.quoteMint===String(NATIVE_MINT)?{amountLamports:item.amountRaw}:{}),
     status:payment?.status==='pending'?'verification-pending':payment?.status==='awaiting-wallet'?'claimable':payment?.status||'claimable',
     ...(payment?.status==='awaiting-wallet'?{approvalOpen:true}:{}),
     ...(payment?.recoverable?{recoverable:true,requiresWalletSignature:true,lastFailedSignature:payment.lastFailedSignature}:{}),
     ...(payment?{payment:visible(payment),signature:payment.signature,payoutSignature:payment.signature}:{})});
   }
  }
  return {wallet,claims:rows};
 }
 async function reservedLamports(){
  const state=await store.read();let total=0n;
  for(const receipt of Object.values(state.appTradeReferralReceipts||{}))if(receipt?.finalized&&receipt.quote?.cluster==='devnet'&&receipt.quote.quoteMint===String(NATIVE_MINT))
   for(const item of receipt.quote.levels||[])if(state.appTradeReferralPayments?.[`${receipt.quote.id}:${item.level}`]?.status!=='paid')total+=BigInt(item.amountRaw);
  return total;
 }
 return {claim,claims,reservedLamports};
}
