import assert from 'node:assert/strict';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {Connection,PublicKey,Transaction} from '@solana/web3.js';
import {createAutomaticRewardChain} from '../../server/automatic-reward-chain.mjs';
import {createFeeRouterService} from '../../server/fee-router-service.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {loadServerEnvironment} from '../../server/environment.mjs';
import {requireProbeSpec,sha256} from './reward-worker-acceptance.mjs';

export const denySigner=publicKey=>({publicKey:new PublicKey(publicKey),remoteSign:async()=>{throw Error('Recovery must never sign.');}});
export async function loadProbe(path,expectedDigest){
  const bytes=await readFile(path),spec=requireProbeSpec(JSON.parse(bytes));
  assert.equal(sha256(bytes),expectedDigest,'The retained public plan digest differs.');
  assert.equal(await realpath(dirname(resolve(path))),spec.directory,'Plan must remain in its original isolated directory.');
  assert.equal(basename(spec.directory),'funded-reward-worker-crash-'+spec.runId,'Dedicated ledger directory required.');
  assert.equal(spec.plan.id,'reward-worker-crash:'+spec.runId);
  assert.equal(spec.plan.cluster,'devnet');assert.equal(spec.plan.mint,spec.mint);
  assert.equal(spec.plan.manifest.leaves.length,1);assert.equal(spec.plan.manifest.asset,spec.asset==='SOL'?'SOL':spec.usdcMint);
  assert.equal(spec.plan.manifest.leaves[0].recipient,spec.recipient);assert.equal(spec.plan.manifest.totalAmount,spec.amount);
  return {spec,store:createAutomaticRewardStore(resolve(spec.directory,'ledger.json'))};
}
export async function probeConnection(){
  assert.equal(process.env.SOLANA_CLUSTER,'devnet','Existing remote app environment must select Devnet.');
  const url=process.env.SOLANA_RPC_URL||(process.env.SOLANA_RPC_URL_FILE?String(await readFile(process.env.SOLANA_RPC_URL_FILE,'utf8')).trim():'');
  assert(url,'Existing remote RPC environment required.');
  const connection=new Connection(url,{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(target,options)=>fetch(target,{...options,signal:AbortSignal.timeout(20000)})});
  assert.equal(await connection.getGenesisHash(),SOLANA_GENESIS.devnet,'RPC must be actual Devnet.');return connection;
}
export function probeAuthority(spec,{loadEnvironment=loadServerEnvironment,createService=createFeeRouterService}={}){
  // Existing production loader only: secrets stay inside the remote app process.
  loadEnvironment();
  const authority=createService({solanaCluster:'devnet',env:process.env}).v3AuthorityKeypair();
  assert(authority?.publicKey?.equals(new PublicKey(spec.authority)),'Existing authority does not match the reviewed public plan.');
  return authority;
}
export const probeChain=(connection,spec,authority=denySigner(spec.authority))=>createAutomaticRewardChain({connection,
  authority,cluster:'devnet',programId:spec.programId,expectedProgramDataSha256:spec.programDataSha256});
export async function oneProbeRow(store,spec){
  const state=await store.read();assert.deepEqual(Object.keys(state.schedules||{}),[spec.plan.id],'Shared schedules are prohibited.');
  assert.equal(Object.keys(state.programs||{}).length,0,'Shared reward programs are prohibited.');
  const plan=state.schedules[spec.plan.id];assert.equal(plan.mint,spec.mint);assert.equal(plan.cycle,spec.cycle);
  assert.equal(plan.manifest.root,spec.plan.manifest.root);assert.equal(plan.manifest.leaves.length,1);return plan;
}
export async function enforceFeeAndReserve(connection,transaction,spec,maximumDebit){
  const [fee,balance]=await Promise.all([connection.getFeeForMessage(transaction.compileMessage(),'finalized'),
    connection.getBalance(new PublicKey(spec.authority),'finalized')]);
  assert(Number.isSafeInteger(fee?.value)&&fee.value>0&&fee.value<=spec.budget.maximumFeePerTransactionLamports,'Fee exceeds retained quote.');
  assert(Number.isSafeInteger(balance)&&BigInt(balance)-BigInt(maximumDebit)>=3000000000n,'Protected 3 SOL reserve would be breached.');
  return fee.value;
}
export const parseProbeWire=wire=>Transaction.from(Buffer.from(wire));
