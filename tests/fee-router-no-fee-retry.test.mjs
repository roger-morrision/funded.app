import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {createFeeRouterService} from '../server/fee-router-service.mjs';
import {deriveMintRouterV3} from '../mint-router-v3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
const key=()=>Keypair.generate().publicKey.toBase58();
function fixture(mutate=()=>{}){
 const mint=key(),programId=key(),authority=key(),keeper=key(),router=deriveMintRouterV3(programId,mint).address;
 const signature='2'.repeat(88),row={signature,mint,programId,router:String(router),scope:'per-mint-v3',cluster:'devnet',
  status:'no-fees',collectedLamports:0,onchainVerified:false,attribution:'unverified',slot:10};
 const launch={mint,creatorWallet:key(),creator:String(router),cluster:'devnet',onchainVerified:true,
  pumpFeeRoute:{scope:'per-mint-v3',programId,router:String(router),initialAuthority:authority,protocolSplit:{},verified:true}};
 const state={collections:{[signature]:row},v3Settlements:{},launches:{[mint]:launch}};mutate(row,state);
 const service=createFeeRouterService({solanaCluster:'devnet',solanaRpcUrl:'http://unused.invalid',devnetTestMode:false,
  store:{read:async()=>state,readLaunch:async()=>launch},
  env:{SOLANA_KEEPER_CONFIGURED:'true',FUNDED_V3_COLLECTION_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,
   FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),FUNDED_SIGNER_URL:'http://unused.invalid',FUNDED_SIGNER_KEYS:`keeper=${keeper},authority=${authority}`},
  Connection:class{async getGenesisHash(){return SOLANA_GENESIS.devnet;}async getBalance(){return 0;}},
  OnlinePumpSdk:class{async fetchBondingCurve(){return{creator:router};}},
  verifyV3LaunchRouterReadiness:async()=>({ready:true,configuredRouter:String(router)}),
  buildMintCreatorFeeCollectionInstructions:async()=>({instructions:[]}),
  sendAndConfirmTransaction:async()=>{throw Error('No transaction may be sent for an empty instruction plan.');}});
 return{service,mint,signature};
}
test('the actual collection service permits another fee check after an exact terminal zero-fee attempt',async()=>{
 const{service,mint}=fixture();
 const result=await service.collectPumpCreatorFees({requestedMint:mint});
 assert.equal(result.status,'nothing-to-collect');assert.equal(result.scope,'per-mint-v3');
 assert.equal(result.mint,mint);assert.equal(result.beforeLamports,0);assert.equal(result.afterLamports,0);
});
test('the inner collection service still blocks pending, nonzero, malformed and contradictory attempts',async()=>{
 for(const mutate of [row=>{row.status='verification-pending';},row=>{row.collectedLamports=1;},
  row=>{row.collectedLamports='0';},row=>{row.onchainVerified=true;},row=>{row.attribution='mint-verified';},
  row=>{row.claimId='a'.repeat(64);},row=>{row.slot=0;},row=>{row.cluster=undefined;},row=>{row.cluster='mainnet-beta';},
  row=>{row.router=key();},(row,state)=>{state.v3Settlements[row.signature]={status:'pending'};},
  (row,state)=>{state.v3Settlements[row.signature]=null;}]){
  const{service,mint}=fixture(mutate);
  await assert.rejects(service.collectPumpCreatorFees({requestedMint:mint}),/prior V3 collection needs finalized settlement/,mutate.toString());
 }
});
