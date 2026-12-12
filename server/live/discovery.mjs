import {PublicKey} from '@solana/web3.js';
import {GLOBAL_PDA,bondingCurvePda} from '@pump-fun/pump-sdk';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {requireSolanaCluster} from '../../solana-network.js';

// Active pages take priority over background registry coverage. Addresses come
// from deterministic PDAs or cluster-verified registry/configuration records.
export function discoverLiveAccounts({cluster,state={},mints=[],primary={},maxMints=64,displayMarkets=new Map()}={}){
  requireSolanaCluster(cluster);
  const registry=[...Object.values(state.launches||{}),...Object.values(state.listings||{})]
    .filter(row=>row?.cluster===cluster&&row.onchainVerified===true);
  const byMint=new Map(registry.map(row=>[row.mint,row]));
  const chosen=[...new Set([...mints,primary.fundedMint,...byMint.keys()].filter(Boolean))].slice(0,maxMints);
  const rows=[];
  for(const value of chosen){
    try{
      const mint=new PublicKey(value),record=byMint.get(value),market=displayMarkets.get(value);
      const quote=new PublicKey(market?.quoteMint||record?.quoteMint||NATIVE_MINT);
      const pool=new PublicKey(value===primary.fundedMint&&primary.pool?primary.pool:market?.pool||record?.poolAddress||record?.pool||canonicalPumpPoolPda(mint,quote));
      const addresses=[mint,bondingCurvePda(mint),GLOBAL_PDA,pool,quote,
        ...[TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].flatMap(program=>[
          getAssociatedTokenAddressSync(mint,pool,true,program),getAssociatedTokenAddressSync(quote,pool,true,program)]),
        ...[market?.poolBaseTokenAccount,market?.poolQuoteTokenAccount].filter(Boolean).map(address=>new PublicKey(address))];
      for(const address of addresses)rows.push({address:address.toBase58(),mint:mint.toBase58()});
    }catch{/* Invalid registry entries must not prevent subscriptions for valid coins. */}
  }
  return rows;
}
