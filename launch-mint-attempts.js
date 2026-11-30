import {Keypair} from '@solana/web3.js';

// Mint signing keys live only in this page's memory. An unsent retry must use
// the same mint as its ticker lease; broadcasts require receipt recovery.
const providers=new WeakMap();
export function beginLaunchMintAttempt({provider,cluster,payer,symbol}){
  let attempts=providers.get(provider);
  if(!attempts){attempts=new Map();providers.set(provider,attempts);}
  const key=JSON.stringify([cluster,String(payer),symbol.trim().toUpperCase()]);
  let attempt=attempts.get(key);
  if(attempt?.busy)throw Error('This ticker already has a launch in progress.');
  if(attempt?.recovery){
    const error=Error('This ticker has a previous transaction. Check its saved receipt before starting another launch.');
    error.launchRecovery={...attempt.recovery};throw error;
  }
  if(!attempt){attempt={mint:Keypair.generate()};attempts.set(key,attempt);}
  attempt.busy=true;
  return {mint:attempt.mint,finish(error){
    attempt.busy=false;
    if(!error){attempts.delete(key);return;}
    if(error.launchRecovery?.broadcastAttempted){
      attempt.recovery={...error.launchRecovery};
      // Recovery needs only public receipts, never the mint signing key.
      attempt.mint=null;
    }
  }};
}
