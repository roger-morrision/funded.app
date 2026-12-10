import {PublicKey} from '@solana/web3.js';

// A base58-shaped string may still exceed the 32-byte Solana address range.
export function isTokenMint(mint) {
  if(typeof mint!=='string')return false;
  try{return new PublicKey(mint).toBase58()===mint;}catch{return false;}
}
