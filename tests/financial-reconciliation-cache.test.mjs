import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {CONFIGURED_DEVNET_PROGRAM as reviewed} from '../configured-devnet-program.js';
import {deriveFinancialVaultRegistry} from '../server/financial-vault-reconciliation.mjs';
import {createProductInsightsRoutes} from '../server/routes/product-insights.mjs';
const key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
test('a registry change during the operations cache lifetime withdraws verified reconciliation without another full store read',async()=>{
 const state={launches:{[key(1)]:{mint:key(1),signature:'s'.repeat(88),slot:50,cluster:'devnet',onchainVerified:true,
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:reviewed.programId,initialAuthority:key(2)}}}};
 const registry=deriveFinancialVaultRegistry(state,'devnet'),checkedAt=new Date().toISOString();
 const witness={schemaVersion:1,cluster:'devnet',scope:'registered-launch-window-sol-vaults',checkedAt,registryHash:registry.registryHash,
  programs:[{programId:reviewed.programId,sha256:reviewed.programDataSha256,verified:true}],
  launchProofs:{[key(1)]:{verified:true,signature:'s'.repeat(88),slot:50}},
  accounts:registry.accounts.map(row=>({...row,status:'verified',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',asset:'SOL',
   scope:'complete-finalized-account-history-since-launch',openingLamports:'0',inflowLamports:'10',outflowLamports:'2',closingLamports:'8',firstSlot:50,firstAvailableBlock:1,closingSlot:100,checkedAt}))};
 let fullReads=0,snapshots=0,launchReads=0;
 const handler=createProductInsightsRoutes({solanaCluster:'devnet',clientKey:()=> 'fixture',respond:(res,status,data)=>Object.assign(res,{status,data}),
  store:{chargeRpcRate:async()=>true,read:async()=>{fullReads++;return structuredClone(state);},readLaunches:async()=>{launchReads++;return Object.values(structuredClone(state).launches);}},
  automaticRewardStore:{readFinancialSnapshot:async()=>{snapshots++;return{financialReconciliation:witness};}}});
 const request=async()=>{const res={};await handler({method:'GET'},res,new URL('https://fixture.invalid/api/financial/operations'));assert.equal(res.status,200);return res.data;};
 assert.equal((await request()).reconciliation.status,'verified');state.launches[key(1)].slot=51;
 assert.equal((await request()).reconciliation.status,'unavailable');assert.equal(fullReads,1);assert.equal(snapshots,1);assert.equal(launchReads,2);
});
