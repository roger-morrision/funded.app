import test from 'node:test';import assert from 'node:assert/strict';import {readFile,mkdtemp,writeFile,realpath,rm,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,dirname,basename} from 'node:path';
import {PublicKey,Transaction,Keypair,SystemProgram} from '@solana/web3.js';import bs58 from 'bs58';
import {verifyCleanupHolderCredits,parseCleanupCreditOptions,archiveEmptyCleanupState} from '../scripts/devnet-e2e/community-holder-credit.mjs';
async function fixture(){
 const p=JSON.parse(await readFile(new URL('./fixtures/community-holder-credit-public.json',import.meta.url),'utf8')),bundle=p.bundle,tx=p.receipt;tx.transaction.message=Transaction.from(Buffer.from(p.transactionBase64,'base64')).compileMessage();
 const cycle={owner:new PublicKey(p.cycleAccount.owner),executable:p.cycleAccount.executable,lamports:p.cycleAccount.lamports,data:Buffer.from(p.cycleAccount.dataBase64,'base64')};let checked=0;
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',getTransaction:async()=>tx,getSignatureStatuses:async()=>({value:[p.statusReceipt]}),getAccountInfo:async()=>cycle};
 return {bundle,connection,tx,cycle,get checked(){return checked;},verifierFactory:()=>({verifyAutomaticPayout:async()=>{checked++;return {mint:bundle.mint,recipient:bundle.wallet,payoutKind:'holder',receiptId:bundle.credits[0].cycle,amountLamports:'14340',netLamports:'14340',proofs:[{signature:bundle.credits[0].signature,slot:bundle.credits[0].slot,cluster:'devnet',commitment:'finalized',verified:true}]};}})};
}
test('only exact finalized production holder credit, paid bitmap and vault debit may explain the native difference',async()=>{
 const f=await fixture(),result=await verifyCleanupHolderCredits({...f,paced:false});assert.equal(result.totalLamports,'14340');assert.equal(result.credits[0].vaultDebitLamports,'14340');assert.equal(f.checked,1);
});
test('wrong wallet, mint, scope, amount, duplicate, failed receipt and unpaid bitmap reject',async()=>{
 for(const mutate of [f=>{f.bundle.wallet=f.bundle.authority;},f=>{f.bundle.mint=f.bundle.wallet;},f=>{f.bundle.scope='top-up';},f=>{f.bundle.credits[0].amountLamports='14341';},
  f=>{f.bundle.credits.push(structuredClone(f.bundle.credits[0]));},f=>{f.tx.meta.err={InstructionError:[0,1]};},f=>{f.bundle.credits[0].slot++;},
  f=>{f.tx.transaction.signatures=['wrong'];},f=>{f.tx.meta.postBalances[0]++;},f=>{f.cycle.data.fill(0,178);},
  f=>{const s=Object.values(f.bundle.ledger.schedules)[0];s.kind='x';},f=>{Object.values(f.bundle.ledger.rewardPools)[0].status='available';},
  f=>{f.verifierFactory=()=>({verifyAutomaticPayout:async()=>{throw Error('Source/funding proof failed');}});}]){
  const f=await fixture();mutate(f);await assert.rejects(verifyCleanupHolderCredits({...f,paced:false}));
 }
});
test('incoming credit option is explicit, unique and limited to aborted cleanup; empty archive requires reconcile',()=>{
 assert.deepEqual(parseCleanupCreditOptions(['--aborted-run','--incoming-holder-credit','proof.json'],{action:'sell'}),{abortedRun:true,incomingHolderBundleFile:'proof.json',archiveEmptyState:false});
 for(const flags of [['--incoming-holder-credit','proof.json'],['--aborted-run','--incoming-holder-credit'],['--aborted-run','--aborted-run'],['--aborted-run','--archive-empty-state']])
  assert.throws(()=>parseCleanupCreditOptions(flags,{action:'sell'}));
});
test('only a validated zero-action cleanup state can be archived; original state and signed journals stay untouched',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'funded-empty-cleanup-')),expected={mint:'mint',wallet:'wallet',funder:'funder',originalStateHash:'a'.repeat(64)};let held=0;
 try{const original='original forensic bytes';await writeFile(join(directory,'state.json'),original);const state={version:1,...expected,localRevision:'b'.repeat(40),actions:{}};await writeFile(join(directory,'cleanup-state.json'),JSON.stringify(state));
  await archiveEmptyCleanupState({directory,expected,assertHeld:async()=>{held++;}});assert.equal(await readFile(join(directory,'state.json'),'utf8'),original);assert(held>0);assert((await readdir(directory)).some(n=>n.startsWith('cleanup-state.empty.')));
  const f=await fixture(),credit=(await verifyCleanupHolderCredits({...f,paced:false})).credits[0],withCredit={...state,incomingHolderCredits:[credit]};await writeFile(join(directory,'cleanup-state.json'),JSON.stringify(withCredit));
  await assert.rejects(archiveEmptyCleanupState({directory,expected,assertHeld:async()=>{}}));await archiveEmptyCleanupState({directory,expected,verifiedIncomingCredits:[credit],assertHeld:async()=>{}});
  const payer=Keypair.generate(),tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:String(Keypair.generate().publicKey)}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));tx.sign(payer);
  const signed={...state,wallet:String(payer.publicKey),actions:{sell:{label:'sell',signature:bs58.encode(tx.signature),transactionBase64:tx.serialize().toString('base64'),wallet:String(payer.publicKey),mint:state.mint,attempted:true,quote:{feeRaw:'1000'},networkFeeCapLamports:'5000',budgetChargeLamports:'3006000'}}};await writeFile(join(directory,'cleanup-state.json'),JSON.stringify(signed));
  await assert.rejects(archiveEmptyCleanupState({directory,expected:{...expected,wallet:String(payer.publicKey)},assertHeld:async()=>{}}));assert.equal(await readFile(join(directory,'state.json'),'utf8'),original);
 }finally{const target=await realpath(directory);assert.equal(dirname(target),await realpath(tmpdir()));assert(basename(target).startsWith('funded-empty-cleanup-'));await rm(target,{recursive:true,force:true});}
});
