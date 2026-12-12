import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverLiveAccounts} from '../server/live/discovery.mjs';
const a='11111111111111111111111111111111',b='So11111111111111111111111111111111111111112';
import {PublicKey} from '@solana/web3.js';
import {canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
test('discovery prioritizes active demand and excludes launches from another cluster',()=>{
  const rows=discoverLiveAccounts({cluster:'devnet',mints:[a],state:{launches:{wrong:{mint:b,cluster:'mainnet-beta',onchainVerified:true}}}});
  assert.ok(rows.some(row=>row.address===a&&row.mint===a));
  assert.ok(!rows.some(row=>row.mint===b));
  assert.ok(rows.length>=7);
});
test('verified registry discovery is bounded and shared accounts retain all mint dependents',()=>{
  const rows=discoverLiveAccounts({cluster:'devnet',mints:[a,b],maxMints:1,state:{}});
  assert.ok(rows.every(row=>row.mint===a));
  assert.ok(rows.length<15);
});
test('discovery follows a verified paired pool snapshot even when registry quoteMint is absent',()=>{
  const quote='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',pool=canonicalPumpPoolPda(new PublicKey(a),new PublicKey(quote)).toBase58();
  const rows=discoverLiveAccounts({cluster:'mainnet-beta',mints:[a],displayMarkets:new Map([[a,{quoteMint:quote,pool,poolBaseTokenAccount:a,poolQuoteTokenAccount:b}]])});
  assert.ok(rows.some(row=>row.address===pool));assert.ok(rows.some(row=>row.address===quote));
});
