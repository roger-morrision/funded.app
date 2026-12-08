import {PublicKey, SystemProgram} from '@solana/web3.js';
import {isDeepStrictEqual} from 'node:util';
import {NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,unpackMint,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {getPumpAmmProgram} from '@pump-fun/pump-swap-sdk';
import {assertRpcNetwork} from '../solana-network.js';
import {allocateTradeReferralFee} from '../app-trade-referrals.js';
import {walletTradeRows} from './wallet-trades.mjs';
import {verifyAppTradeReferralPool} from './app-trade-referral-pool.mjs';

const fail=message=>Object.assign(Error(message),{status:409,code:'INVALID_APP_TRADE_REFERRAL_RECEIPT'});
const address=value=>value?.pubkey ? address(value.pubkey) : value?.toBase58?.() || String(value);
const raw=value=>{if(!/^(0|[1-9]\d*)$/.test(String(value)))throw fail('Receipt amount is invalid.');return BigInt(value);};
export const appTradeReferralMemo=id=>`app-trade-referrals:${id}`;
const tokens=new Set([String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)]);

// Parsed instruction identity and raw token metadata come from finalized RPC, never the caller.
export function verifyAppTradeFeeTransfers({transaction,quote,quoteTokenProgram}) {
 const message=transaction.transaction.message,meta=transaction.meta;
 const keys=(message.accountKeys||[]).map(address),instructions=message.instructions||[];
 if(quote.trader===quote.treasury||quote.trader===quote.referralVault||quote.treasury===quote.referralVault)
  throw fail('Trade fee accounts must be distinct.');
 const signer=message.accountKeys.find(row=>address(row)===quote.trader);
 if(signer?.signer!==true)throw fail('The trader did not sign this receipt.');
 const memos=instructions.filter(row=>address(row.programId)==='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'&&typeof row.parsed==='string'
  &&row.parsed.startsWith('app-trade-referrals:'));
 if(memos.length!==1||memos[0].parsed!==appTradeReferralMemo(quote.id))throw fail('Receipt must contain exactly one matching quote memo.');
 const native=quote.quoteMint===String(NATIVE_MINT);
 const balances=new Map();
 for(const [rows,sign] of [[meta.preTokenBalances||[],-1n],[meta.postTokenBalances||[],1n]])for(const row of rows){
  if(row.mint!==quote.quoteMint)continue;
  if(row.uiTokenAmount?.decimals!==quote.quoteDecimals)throw fail('Receipt quote decimals disagree.');
  const previous=balances.get(row.accountIndex)||{owner:row.owner,delta:0n};
  if(previous.owner!==row.owner)throw fail('Receipt token account owner changed.');
  balances.set(row.accountIndex,{owner:row.owner,delta:previous.delta+sign*raw(row.uiTokenAmount.amount)});
 }
 for(const [recipient,expected] of [[quote.treasury,raw(quote.treasuryRaw)],[quote.referralVault,raw(quote.referralRaw)]]){
  let paid=0n;
  for(const instruction of instructions){
   const parsed=instruction.parsed,info=parsed?.info,program=address(instruction.programId);
   if(!info)continue;
   if(native&&program===String(SystemProgram.programId)&&parsed.type==='transfer'&&info.destination===recipient){
    if(info.source!==quote.trader)throw fail('Trade fee was not funded by the trader.');
    if(!Number.isSafeInteger(info.lamports)||info.lamports<0)throw fail('Unsafe SOL fee amount.');paid+=BigInt(info.lamports);
   }else if(!native&&tokens.has(program)&&['transfer','transferChecked'].includes(parsed.type)){
    const destination=balances.get(keys.indexOf(info.destination));
    if(destination?.owner!==recipient)continue;
    const source=balances.get(keys.indexOf(info.source));
    const ata=owner=>getAssociatedTokenAddressSync(new PublicKey(quote.quoteMint),new PublicKey(owner),true,quoteTokenProgram).toBase58();
    if(program!==quoteTokenProgram.toBase58()||info.destination!==ata(recipient)||info.source!==ata(quote.trader))
     throw fail('Quoted token fees must use the exact canonical associated token accounts and mint owner program.');
    if(info.authority!==quote.trader||source?.owner!==quote.trader||info.mint&&info.mint!==quote.quoteMint)
     throw fail('Token fee was not funded by the trader in the quoted asset.');
    paid+=raw(info.tokenAmount?.amount??info.amount);
   }
  }
  if(paid!==expected)throw fail('Receipt does not prove the exact same-transaction trade fee transfer.');
  if(expected===0n)continue;
  let delta;
  if(native){const index=keys.indexOf(recipient),pre=meta.preBalances?.[index],post=meta.postBalances?.[index];
   if(index<0||!Number.isSafeInteger(pre)||!Number.isSafeInteger(post))throw fail('SOL recipient balances are unavailable.');
   delta=BigInt(post)-BigInt(pre);
  }else delta=[...balances.values()].filter(row=>row.owner===recipient).reduce((sum,row)=>sum+row.delta,0n);
  if(delta!==expected)throw fail('Trade fee recipient balance delta is not exact.');
 }
 return true;
}

export async function verifyAppTradeReferralReceipt({connection,quote,signature}) {
 if(quote?.cluster!=='devnet')throw fail('App trading-fee referral receipts require Devnet.');
 const createdAt=Date.parse(quote.createdAt),expiresAt=Date.parse(quote.expiresAt);
 if(!Number.isFinite(createdAt)||!Number.isFinite(expiresAt)||expiresAt<=createdAt||!Number.isSafeInteger(quote.tradeBps)||quote.tradeBps<1||quote.tradeBps>500
  ||!Number.isInteger(quote.quoteDecimals)||quote.quoteDecimals<0||quote.quoteDecimals>12
  ||['feeRaw','treasuryRaw','referralRaw','quoteAmountRaw'].some(field=>typeof quote[field]!=='string'||!/^(0|[1-9]\d*)$/.test(quote[field])))
  throw fail('Saved trade fee quote is invalid.');
 if(!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(String(signature||'')))throw fail('Invalid trade receipt signature.');
 await assertRpcNetwork(connection,'devnet');
 const [statuses,transaction]=await Promise.all([
  connection.getSignatureStatuses([signature],{searchTransactionHistory:true}),
  connection.getParsedTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]);
 const status=statuses?.value?.[0];
 if(status?.confirmationStatus!=='finalized'||!transaction)throw Object.assign(Error('The finalized trade receipt is not yet available.'),{status:503});
 if(status.err||transaction.meta?.err!==null)throw fail('A successful finalized trade receipt is required.');
 const reference={signature,slot:status.slot,confirmationStatus:'finalized'};
 let allowedPools=[];
 if(quote.poolAddress)allowedPools=[await verifyAppTradeReferralPool({connection,poolAddress:quote.poolAddress,mint:quote.mint,quoteMint:quote.quoteMint})];
 let quoteTokenProgram;
 if(quote.quoteMint!==String(NATIVE_MINT)){
  const mintKey=new PublicKey(quote.quoteMint),account=await connection.getAccountInfo(mintKey,'finalized');
  if(!account)throw Object.assign(Error('The finalized quote mint is unavailable.'),{status:503});
  if(![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>account.owner.equals(program)))throw fail('Quote mint owner is not an approved token program.');
  try{const mint=unpackMint(mintKey,account,account.owner);if(!mint.isInitialized||mint.decimals!==quote.quoteDecimals||mint.tlvData.length)throw Error('Invalid quote mint.');}
  catch{throw fail('Quote mint decimals or transfer extensions are invalid.');}
  quoteTokenProgram=account.owner;
 }
 const coder=getPumpAmmProgram(connection).coder.events;
 let rows;try{rows=walletTradeRows({transaction,reference,wallet:quote.trader,decodePoolEvent:coder.decode.bind(coder),anyQuote:true,allowedPools});}
 catch(error){if(['logs-incomplete','logs-unavailable'].includes(error.reason))throw error;throw fail(error.message);}
 const matches=rows.filter(row=>['curve','pool'].includes(row.route)&&row.mint===quote.mint&&row.side===quote.side
  &&(row.quoteMint||String(NATIVE_MINT))===quote.quoteMint&&(row.quoteDecimals??9)===quote.quoteDecimals
  &&(!quote.poolAddress||row.poolAddress===quote.poolAddress));
 if(matches.length!==1||rows.length!==1)throw fail('Receipt must prove one actual Pump or PumpSwap trade with the quoted identity.');
 const time=transaction.blockTime*1000;
 if(time<createdAt-1000||time>expiresAt)throw fail('Trade did not execute within the saved quote window.');
 let allocation;try{allocation=allocateTradeReferralFee({feeRaw:quote.feeRaw,trader:quote.trader,upline:quote.upline,policy:quote.policy});}
 catch(error){throw fail(error.message);}
 if(allocation.treasuryRaw!==quote.treasuryRaw||allocation.referralRaw!==quote.referralRaw
  ||!isDeepStrictEqual(allocation.levels,quote.levels))throw fail('Saved trade referral allocation changed.');
 const computed=(raw(quote.quoteAmountRaw)*BigInt(quote.tradeBps)+9999n)/10000n;
 if(computed!==raw(quote.feeRaw))throw fail('Saved trade fee is not derived from the quoted gross amount.');
 verifyAppTradeFeeTransfers({transaction,quote,quoteTokenProgram});
 return {quote:structuredClone(quote),signature,finalized:true,status:'finalized',blockTime:transaction.blockTime,slot:transaction.slot,
  feeRaw:quote.feeRaw,quoteMint:quote.quoteMint,quoteDecimals:quote.quoteDecimals,trader:quote.trader,mint:quote.mint,
  upline:[...quote.upline],source:'app-trade-referral',balanceDeltaVerified:true};
}
