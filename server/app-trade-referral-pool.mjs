import {PublicKey} from '@solana/web3.js';
import {PUMP_AMM_SDK} from '@pump-fun/pump-swap-sdk';
import {assertVerifiedQuotePoolIdentity} from '../pump-trading.js';

// Pool identity is independent of current liquidity: an old successful receipt remains
// payable after another trader withdraws liquidity. The SDK builder checks liquidity too.
export async function verifyAppTradeReferralPool({connection,poolAddress,mint,quoteMint}){
 const poolKey=new PublicKey(poolAddress),mintKey=new PublicKey(mint),quoteKey=new PublicKey(quoteMint);
 const account=await connection.getAccountInfo(poolKey,'finalized');
 if(!account)throw Object.assign(Error('The finalized pool identity is unavailable.'),{status:503});
 try{
  const pool=PUMP_AMM_SDK.decodePool(account);
  assertVerifiedQuotePoolIdentity({poolAccountInfo:account,pool},poolKey,mintKey,quoteKey);
 }catch{throw Object.assign(Error('The quoted PumpSwap pool owner, mint pair or derived identity is invalid.'),{status:409,code:'INVALID_APP_TRADE_REFERRAL_RECEIPT'});}
 return {poolAddress:poolKey.toBase58(),mint:mintKey.toBase58(),quoteMint:quoteKey.toBase58()};
}
