import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {CONFIGURED_DEVNET_PROGRAM as reviewed} from '../configured-devnet-program.js';
import * as reconciliation from '../server/financial-vault-reconciliation.mjs';
const key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
const now=1_800_000_000_000;
function state(agency=false){return{launches:{[key(1)]:{mint:key(1),signature:'s'.repeat(88),slot:50,cluster:'devnet',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3',verified:true,
 programId:reviewed.programId,initialAuthority:key(2),protocolSplit:agency?{agencyPercent:10}:{}}}}};}
function witness(registry){return{schemaVersion:1,cluster:'devnet',scope:'registered-launch-window-sol-vaults',registryHash:registry.registryHash,
 checkedAt:new Date(now).toISOString(),launchProofs:Object.fromEntries(registry.launches.map(row=>[row.mint,{verified:true,slot:row.coverageStartSlot,signature:row.launchSignature}])),programs:[{programId:reviewed.programId,sha256:reviewed.programDataSha256,verified:true}],
 accounts:registry.accounts.map(row=>({...row,status:'verified',cluster:'devnet',asset:'SOL',scope:'complete-finalized-account-history-since-launch',coverageStartSlot:50,
 openingLamports:'0',inflowLamports:'10',outflowLamports:'2',closingLamports:'8',firstSlot:50,firstAvailableBlock:1,genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',closingSlot:100,checkedAt:new Date(now).toISOString()}))};}
test('derives agency category 7 plus reward vault and reserve and exposes only explicit bounded SOL scope',()=>{
 assert.equal(typeof reconciliation.deriveFinancialVaultRegistry,'function');
 const app=state(true),registry=reconciliation.deriveFinancialVaultRegistry(app,'devnet');assert.equal(registry.accounts.length,10);
 const result=reconciliation.publicFinancialReconciliation(app,{financialReconciliation:witness(registry)},'devnet',now);
 assert.equal(result.status,'verified');assert.equal(result.asset,'SOL');assert.equal(result.verifiedAccounts,10);assert.equal(result.closingLamports,'80');
 assert.equal(result.currentRpcRecheck,false);assert.ok(result.excludedScopes.includes('recipient-wallets'));assert.equal(result.accounts,undefined);
});
test('stale wrong-cluster changed-registry duplicate and false balance witnesses cannot claim verified coverage',()=>{
 assert.equal(typeof reconciliation.deriveFinancialVaultRegistry,'function');
 for(const mutate of [w=>{w.checkedAt=new Date(now-300001).toISOString();},w=>{w.cluster='mainnet-beta';},w=>{w.registryHash='changed';},
  w=>{w.accounts[1]=w.accounts[0];},w=>{w.accounts[0].closingLamports='9';},w=>{w.programs[0].sha256='f'.repeat(64);},
  w=>{w.accounts[0].checkedAt=new Date(now-300001).toISOString();},w=>{w.accounts[0].firstAvailableBlock=60;},w=>{delete w.launchProofs;},
  w=>{w.accounts[0].genesisHash='wrong';}]){
  const app=state(),registry=reconciliation.deriveFinancialVaultRegistry(app,'devnet'),w=witness(registry);mutate(w);
  assert.notEqual(reconciliation.publicFinancialReconciliation(app,{financialReconciliation:w},'devnet',now).status,'verified');
 }
});

test('cached verified account coverage expires at its oldest observation and different closing banks expose no aggregate',()=>{
 assert.equal(typeof reconciliation.currentFinancialReconciliation,'function');
 const app=state(),registry=reconciliation.deriveFinancialVaultRegistry(app,'devnet'),w=witness(registry);
 w.accounts[0].checkedAt=new Date(now-299999).toISOString();w.accounts[0].closingSlot=101;
 const result=reconciliation.publicFinancialReconciliation(app,{financialReconciliation:w},'devnet',now);
 assert.equal(result.status,'verified');assert.equal(result.closingLamports,null);
 assert.equal(reconciliation.currentFinancialReconciliation(result,now+2).status,'unavailable');
});
test('incomplete proof retains truthful account coverage without an aggregate closing balance',()=>{
 assert.equal(typeof reconciliation.deriveFinancialVaultRegistry,'function');const app=state(),registry=reconciliation.deriveFinancialVaultRegistry(app,'devnet'),w=witness(registry);
 w.accounts[0]={...registry.accounts[0],status:'unavailable',reason:'history-pruned'};
 const result=reconciliation.publicFinancialReconciliation(app,{financialReconciliation:w},'devnet',now);
 assert.equal(result.status,'partial');assert.equal(result.verifiedAccounts,8);assert.equal(result.expectedAccounts,9);assert.equal(result.closingLamports,null);
});

test('a proved absent account contributes zero coverage but an absent marker cannot conceal positive opening or movements',()=>{
 const app=state(),registry=reconciliation.deriveFinancialVaultRegistry(app,'devnet'),w=witness(registry);
 Object.assign(w.accounts[0],{accountAbsent:true,firstSlot:null,openingLamports:'0',inflowLamports:'0',outflowLamports:'0',closingLamports:'0',transactionCount:0});
 assert.equal(reconciliation.publicFinancialReconciliation(app,{financialReconciliation:w},'devnet',now).status,'verified');
 Object.assign(w.accounts[0],{openingLamports:'1',closingLamports:'1'});
 assert.equal(reconciliation.publicFinancialReconciliation(app,{financialReconciliation:w},'devnet',now).status,'partial');
});
