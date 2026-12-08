import {PublicKey,Transaction} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,unpackAccount,unpackMint,
 getAssociatedTokenAddressSync,createAssociatedTokenAccountIdempotentInstruction,getAccountLen,getExtensionTypes,getAccountTypeOfMintType,ExtensionType} from '@solana/spl-token';
import bs58 from 'bs58';

const LIMIT=1232,NET=String(import.meta.env?.VITE_SOLANA_CLUSTER||'devnet');
const journalKey=wallet=>`funded.trade-account-setup.${NET}.${wallet}.v1`;
const requireCondition=(ok,message)=>{if(!ok)throw Error(message);};
const safeAmount=value=>Number.isSafeInteger(value)&&value>=0;
export function tradePacketBytes(instructions,user){
 const message=new Transaction({feePayer:user,recentBlockhash:String(PublicKey.default)}).add(...instructions).compileMessage();
 return message.serialize().length+1+64*message.header.numRequiredSignatures;
}
function canonicalCreates(trade){
 const entries=new Map();
 for(const ix of trade.instructions){
  if(!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID))continue;
  const [payer,account,owner,mint,,program]=ix.keys;
  requireCondition(ix.keys.length===6&&ix.data.length===1&&ix.data[0]===1&&payer.pubkey.equals(trade.user)
   &&[TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(key=>key.equals(program.pubkey)),'Trade setup requires canonical idempotent token account instructions.');
  const ata=getAssociatedTokenAddressSync(mint.pubkey,owner.pubkey,true,program.pubkey);
  const expected=createAssociatedTokenAccountIdempotentInstruction(trade.user,ata,owner.pubkey,mint.pubkey,program.pubkey);
  requireCondition(ix.keys.every((row,i)=>row.pubkey.equals(expected.keys[i].pubkey)&&row.isSigner===expected.keys[i].isSigner
   &&row.isWritable===expected.keys[i].isWritable),'Trade setup token account is not canonical.');
  entries.set(String(account.pubkey),{ix,account:account.pubkey,owner:owner.pubkey,mint:mint.pubkey,program:program.pubkey});
 }
 requireCondition(entries.size>0,'This trade exceeds the network packet limit and cannot use token account setup.');
 return [...entries.values()];
}
async function readAccounts(connection,entries,{requireExisting=false}={}){
 const keys=[...new Map(entries.flatMap(row=>[row.account,row.mint]).map(key=>[String(key),key])).values()];
 const values=await connection.getMultipleAccountsInfo(keys,'finalized');
 requireCondition(Array.isArray(values)&&values.length===keys.length,'Finalized trade setup account coverage is unavailable.');
 const accounts=new Map(keys.map((key,i)=>[String(key),values[i]]));
 return entries.map(row=>{
  const mintInfo=accounts.get(String(row.mint)),info=accounts.get(String(row.account));
  requireCondition(mintInfo?.owner.equals(row.program),'Trade setup mint owner program changed.');
  const mint=unpackMint(row.mint,mintInfo,row.program);requireCondition(mint.isInitialized,'Trade setup mint is uninitialized.');
  if(info){
   requireCondition(info.owner.equals(row.program),'Trade setup token account owner program changed.');
   const token=unpackAccount(row.account,info,row.program);
   requireCondition(token.isInitialized&&!token.isFrozen&&token.mint.equals(row.mint)&&token.owner.equals(row.owner),
    'Trade setup token account mint or owner changed.');
  }else requireCondition(!requireExisting,'Trade setup token account disappeared. Refresh before signing.');
  const size=row.program.equals(TOKEN_PROGRAM_ID)?165:getAccountLen([...getExtensionTypes(mint.tlvData).map(getAccountTypeOfMintType),ExtensionType.ImmutableOwner]);
  return {...row,missing:!info,size};
 });
}
function setupError(signature,cause){
 return Object.assign(Error(`Account setup is uncertain. Reconcile original setup signature ${signature} before approving another trade.`,{cause}),{setupSignature:signature});
}
async function finalizedSetup(connection,row){
 const [statuses,raw]=await Promise.all([connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true}),
  connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0})]);
 const status=statuses.value?.[0];
 if(status?.confirmationStatus!=='finalized'||!raw)return null;
 const saved=Transaction.from(Buffer.from(row.transactionBase64,'base64'));
 requireCondition(raw.transaction.message.serialize().equals(saved.serializeMessage()),'Original account setup message differs from its finalized receipt.');
 requireCondition(saved.verifySignatures()&&bs58.encode(saved.signature)===row.signature,'Original account setup signature is invalid.');
 const signatures=saved.signatures.map(item=>bs58.encode(item.signature)),meta=raw.meta,accountCount=saved.compileMessage().accountKeys.length;
 requireCondition(Array.isArray(raw.transaction.signatures)&&JSON.stringify(raw.transaction.signatures)===JSON.stringify(signatures),
  'Original account setup landed signatures differ from the saved wire.');
 requireCondition(Number.isSafeInteger(raw.slot)&&raw.slot>0&&Number.isSafeInteger(status.slot)&&status.slot===raw.slot,
  'Original account setup finalized slot is invalid.');
 requireCondition(meta&&status.err!==undefined&&meta.err!==undefined&&JSON.stringify(status.err)===JSON.stringify(meta.err),
  'Original account setup finalization proof disagrees.');
 requireCondition(safeAmount(meta.fee)&&Array.isArray(meta.preBalances)&&Array.isArray(meta.postBalances)
  &&meta.preBalances.length===accountCount&&meta.postBalances.length===accountCount
  &&[...meta.preBalances,...meta.postBalances].every(safeAmount),'Original account setup balance metadata is unavailable.');
 return raw.meta.err?'failed':'finalized';
}

// Separate setup never contains swap, fee transfer or entitlement memo instructions.
// The signed original survives uncertain RPC responses and is never replaced automatically.
export async function preparePacketSafeTrade({connection,provider,trade,refreshTrade,assertWalletCurrent=()=>{},onStatus=()=>{},
 onSetupPrepared,setupStorage=globalThis.localStorage}){
 const key=journalKey(String(trade.user));
 let previous;
 const readableJournal=setupStorage&&typeof setupStorage.getItem==='function'&&typeof setupStorage.setItem==='function';
 if(setupStorage){try{requireCondition(readableJournal,'Account setup recovery journal is unreadable.');
  const value=setupStorage.getItem(key);requireCondition(value===null||typeof value==='string','Account setup recovery journal is unreadable.');
  previous=JSON.parse(value||'null');}catch{throw Error('Account setup recovery journal is unreadable.');}}
 const save=async row=>{
  requireCondition(readableJournal,'Persistent readable account setup recovery journal is unavailable.');
  const serialized=JSON.stringify(row);setupStorage.setItem(key,serialized);
  requireCondition(setupStorage.getItem(key)===serialized,'Account setup recovery journal could not be persisted.');
  await onSetupPrepared?.({...row});
 };
 if(previous?.state==='pending'){
  const outcome=await finalizedSetup(connection,previous).catch(()=>null);
  if(!outcome)throw setupError(previous.signature);
  await save({...previous,state:outcome});
  if(outcome==='failed')throw Error('Original account setup failed on-chain. Review the receipt, then approve a fresh setup.');
 }
 if(tradePacketBytes(trade.instructions,trade.user)<=LIMIT)return trade;
 requireCondition(readableJournal,'Persistent readable account setup recovery journal is unavailable.');
 requireCondition(typeof refreshTrade==='function','This trade requires fresh pricing after account setup.');
 const entries=canonicalCreates(trade),checked=await readAccounts(connection,entries),missing=checked.filter(row=>row.missing);
 if(missing.length){
  const latest=await connection.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:trade.user,recentBlockhash:latest.blockhash}).add(...missing.map(row=>row.ix));
  requireCondition(tradePacketBytes(tx.instructions,trade.user)<=LIMIT,'Account setup exceeds the network packet limit.');
  const fee=await connection.getFeeForMessage(tx.compileMessage(),'confirmed');
  requireCondition(safeAmount(fee?.value),'Account setup network fee is unavailable.');
  let rent=0n;
  for(const row of missing){const amount=await connection.getMinimumBalanceForRentExemption(row.size,'confirmed');requireCondition(safeAmount(amount),'Account setup rent is unavailable.');rent+=BigInt(amount);}
  const balance=await connection.getBalance(trade.user,'confirmed');requireCondition(safeAmount(balance),'Account setup wallet balance is unavailable.');
  requireCondition(BigInt(balance)>=rent+BigInt(fee.value),'Insufficient SOL for account setup rent and network fee.');
  onStatus(`Approve token account setup: ${(Number(rent)/1e9).toFixed(9)} SOL refundable rent plus ${(fee.value/1e9).toFixed(9)} SOL network fee. The trade needs a separate approval after setup finalizes.`);
  assertWalletCurrent();const message=tx.serializeMessage(),signed=await provider.signTransaction(tx);assertWalletCurrent();
  const reviewed=Transaction.from(signed.serialize());
  requireCondition(reviewed.serializeMessage().equals(message)&&reviewed.verifySignatures(),'Wallet changed the reviewed account setup. Nothing was submitted.');
  const wire=reviewed.serialize(),signature=bs58.encode(reviewed.signature),row={wallet:String(trade.user),mint:String(trade.mint),
   signature,transactionBase64:wire.toString('base64'),...latest,state:'pending',rentLamports:String(rent),networkFeeLamports:String(fee.value)};
  await save(row);assertWalletCurrent();
  try{
   const submitted=await connection.sendRawTransaction(wire,{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2});
   requireCondition(submitted===signature,'RPC returned a different account setup signature.');
   onStatus('Account setup submitted. Waiting for finalization before refreshing your trade quote.');
   const deadline=Date.now()+120000;let outcome=null;
   do{outcome=await finalizedSetup(connection,row);if(outcome)break;await new Promise(resolve=>setTimeout(resolve,1500));}while(Date.now()<deadline);
   if(!outcome)throw setupError(signature);
   await save({...row,state:outcome});
   if(outcome==='failed')throw Object.assign(Error('Account setup failed on-chain. Review the receipt before trying again.'),{setupFinalizedFailure:true});
   trade.accountSetup={signature,rentLamports:String(rent),networkFeeLamports:String(fee.value)};
  }catch(error){if(error.setupFinalizedFailure)throw error;throw setupError(signature,error);}
  assertWalletCurrent();
 }
 onStatus('Token accounts verified. Refreshing the trade and referral quote for your approval.');
 const refreshed=await refreshTrade();assertWalletCurrent();
 requireCondition(refreshed.side===trade.side&&refreshed.mint.equals(trade.mint)&&refreshed.user.equals(trade.user)
  &&refreshed.inputAmount===trade.inputAmount&&refreshed.slippagePercent===trade.slippagePercent&&refreshed.quoteMint===trade.quoteMint
  &&refreshed.quoteDecimals===trade.quoteDecimals,'Refreshed trade identity changed. Review a fresh trade.');
 if(trade.feePolicy?.tradeReferralQuote)requireCondition(refreshed.feePolicy?.tradeReferralQuote
  &&refreshed.feePolicy.tradeReferralQuote.id!==trade.feePolicy.tradeReferralQuote.id,'Account setup requires a fresh trading-fee referral quote.');
 const refreshedEntries=canonicalCreates(refreshed);await readAccounts(connection,refreshedEntries,{requireExisting:true});assertWalletCurrent();
 const instructions=refreshed.instructions.filter(ix=>!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
 requireCondition(tradePacketBytes(instructions,trade.user)<=LIMIT,'Trade still exceeds the network packet limit after account setup.');
 Object.assign(trade,refreshed,{instructions});return trade;
}
