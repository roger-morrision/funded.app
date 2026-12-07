import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {CONFIGURED_DEVNET_PROGRAM as reviewed} from '../configured-devnet-program.js';
import {buildFinalizedSolVaultWitness} from '../server/financial-vault-reconciliation-run.mjs';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {publicFinancialReconciliation} from '../server/financial-vault-reconciliation.mjs';
const key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
const genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
test('bounded account concurrency uses the requested slots and rejects unsafe limits before any RPC',async()=>{
 const f=fixture();let active=0,peak=0;
 const original=f.args.reconcile;f.args.reconcile=async input=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,5));try{return await original(input);}finally{active--;}};
 await buildFinalizedSolVaultWitness({...f.args,accountConcurrency:4});assert.equal(peak,4);
 peak=0;await buildFinalizedSolVaultWitness(f.args);assert.equal(peak,6);
 for(const accountConcurrency of [0,9,1.5])await assert.rejects(buildFinalizedSolVaultWitness({...f.args,accountConcurrency}),/concurrency/);
});
function fixture(){
 const mint=key(1),signature='s'.repeat(88),state={launches:{[mint]:{mint,signature,slot:50,onchainVerified:true,cluster:'devnet',
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:reviewed.programId,initialAuthority:key(2)}}}};
 const f={state,programReads:0,reconciliations:0};
 f.args={state,connection:{getGenesisHash:async()=>genesis,getFirstAvailableBlock:async()=>1},
  readProgramEvidence:async()=>{f.programReads++;return{account:{executable:true},sha256:reviewed.programDataSha256};},
  verifyLaunch:async()=>({mint,signature,slot:50,onchainVerified:true}),
  reconcile:async({coverageStartSlot,cluster,address})=>{f.reconciliations++;return{status:'verified',cluster,address,asset:'SOL',genesisHash:genesis,
   scope:'complete-finalized-account-history-since-launch',coverageStartSlot,firstAvailableBlock:1,firstSlot:50,closingSlot:100,
   openingLamports:'0',inflowLamports:'10',outflowLamports:'2',closingLamports:'8',checkedAt:new Date().toISOString(),transactions:[{signature:'proof'}]};}};
 return f;
}
test('operator artifact preserves complete transaction evidence while published financial snapshot carries only bounded account summaries',async t=>{
 const f=fixture(),{artifact,witness}=await buildFinalizedSolVaultWitness(f.args);
 assert.equal(f.programReads,2);assert.equal(f.reconciliations,9);assert.equal(artifact.accounts[0].transactions.length,1);assert.equal(witness.accounts[0].transactions,undefined);
 assert.equal(publicFinancialReconciliation(f.state,{financialReconciliation:witness},'devnet').status,'verified');
 const directory=await mkdtemp(join(tmpdir(),'financial-witness-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=createAutomaticRewardStore(join(directory,'rewards.json'));await store.transaction(state=>{state.financialReconciliation=witness;state.communityDrops={secret:'excluded'};});
 const snapshot=await store.readFinancialSnapshot();assert.deepEqual(snapshot.financialReconciliation,witness);assert.equal(snapshot.communityDrops,undefined);
});
test('changed or unverified launch floors never start account proofs and changed bytecode aborts publication',async()=>{
 const f=fixture();f.args.verifyLaunch=async()=>({slot:51,onchainVerified:true});
 const {witness}=await buildFinalizedSolVaultWitness(f.args);assert.equal(f.reconciliations,0);assert(witness.accounts.every(row=>row.status==='unavailable'));
 assert.equal(publicFinancialReconciliation(f.state,{financialReconciliation:witness},'devnet').status,'unavailable');
 const g=fixture();g.args.readProgramEvidence=async()=>({account:{executable:true},sha256:++g.programReads===1?reviewed.programDataSha256:'changed'});
 await assert.rejects(buildFinalizedSolVaultWitness(g.args),/changed during reconciliation/);
 const h=fixture();h.args.connection.getGenesisHash=async()=> 'wrong';await assert.rejects(buildFinalizedSolVaultWitness(h.args),/genesis/);assert.equal(h.programReads,0);
});

test('absent derived accounts remain in verified coverage while network/archive metadata is shared and rechecked once at scan end',async()=>{
 const f=fixture();delete f.args.reconcile;let genesisReads=0,archiveReads=0,accountReads=0;
 f.args.connection={getGenesisHash:async()=>{genesisReads++;return genesis;},getFirstAvailableBlock:async()=>{archiveReads++;return 1;},
  getSignaturesForAddress:async()=>[],getAccountInfoAndContext:async()=>{accountReads++;return{context:{slot:100},value:null};}};
 const {witness}=await buildFinalizedSolVaultWitness(f.args);
 assert.equal(witness.accounts.length,9);assert(witness.accounts.every(row=>row.accountAbsent&&row.closingLamports==='0'));
 assert.equal(publicFinancialReconciliation(f.state,{financialReconciliation:witness},'devnet').status,'verified');
 assert.equal(genesisReads,2);assert.equal(archiveReads,2);assert.equal(accountReads,9);
 archiveReads=0;f.args.connection.getFirstAvailableBlock=async()=>++archiveReads===1?1:51;
 await assert.rejects(buildFinalizedSolVaultWitness(f.args),/Archive coverage advanced/);
});
