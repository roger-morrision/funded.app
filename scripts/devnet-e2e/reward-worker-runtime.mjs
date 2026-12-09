import assert from 'node:assert/strict';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {Connection,PublicKey,Transaction,Message,VersionedTransaction,SystemProgram,ComputeBudgetProgram} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,unpackAccount,unpackMint} from '@solana/spl-token';
import nacl from 'tweetnacl';
import {createAutomaticRewardChain} from '../../server/automatic-reward-chain.mjs';
import {createFeeRouterService} from '../../server/fee-router-service.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {loadServerEnvironment} from '../../server/environment.mjs';
import {parseCycleFields} from '../../server/reward-account-codec.mjs';
import {bitmapPaid} from '../../server/reward-rent.mjs';
import {rewardPayoutProof} from '../../server/reward-payout-evidence.mjs';
import {rewardAddresses} from '../../server/automatic-reward-chain.mjs';
import {bitmapCanonicalRows} from '../../server/reward-bitmap-attempt.mjs';
import {rewardBatchTransaction} from '../../server/reward-batch.mjs';
import {requireProbeSpec,sha256,bitmapProbe,bitmapProbeAttempt,bitmapMissingAtas,probePayoutMaximumDebit,DEVNET_USDC} from './reward-worker-acceptance.mjs';

export const denySigner=publicKey=>({publicKey:new PublicKey(publicKey),remoteSign:async()=>{throw Error('Recovery must never sign.');}});
export {waitForProbeTermination} from './probe-child-checkpoint.mjs';
export const executeProbeScheduler=(scheduler,spec)=>bitmapProbe(spec)?scheduler.execute():scheduler.execute(Math.floor(Date.now()/1000),[spec.plan.id]);
export function instrumentProbeSigner(signer,counters,{beforeSign=async()=>{}}={}){
  return{publicKey:signer.publicKey,remoteRole:signer.remoteRole,remoteSign:async(bytes,version)=>{
    assert.equal(version,'legacy');await beforeSign(bytes);counters.signingCalls++;
    if(typeof signer.remoteSign==='function')return signer.remoteSign(bytes,version);
    return nacl.sign.detached(bytes,signer.secretKey);
  }};
}
export async function readBitmapProbeRecipients(connection,spec,{recheck=false}={}){
  requireProbeSpec(spec);assert(bitmapProbe(spec));const recipients=spec.recipients.map(value=>new PublicKey(value));
  const mint=new PublicKey(DEVNET_USDC),atas=recipients.map(wallet=>getAssociatedTokenAddressSync(mint,wallet)),source=getAssociatedTokenAddressSync(mint,new PublicKey(spec.authority));
  const accounts=await connection.getMultipleAccountsInfo(spec.asset==='USDC'?[...recipients,...atas,source,mint]:recipients,'finalized');
  assert(Array.isArray(accounts)&&accounts.length===(spec.asset==='USDC'?6:2),'Recipient/source account response is incomplete.');
  const rows=recipients.map((recipient,index)=>{
    const account=accounts[index];assert(account?.owner.equals(SystemProgram.programId)&&account.executable===false&&account.data.length===0
      &&Number.isSafeInteger(account.lamports)&&account.lamports>0,'Both approved recipients must remain funded public wallet accounts.');
    const row={recipient:String(recipient),lamports:String(account.lamports),funded:true};
    if(spec.asset==='USDC'){
      const info=accounts[index+2];Object.assign(row,{ata:String(atas[index]),ataExists:!!info});
      if(info){const token=unpackAccount(atas[index],info,TOKEN_PROGRAM_ID);assert(token.mint.equals(mint)&&token.owner.equals(recipient)&&!token.isFrozen,'Canonical recipient ATA owner or mint differs.');row.tokenUnits=String(token.amount);}
      if(recheck)assert(spec.recipientPreflight[index].ataExists===false||row.ataExists,'An extra unquoted recipient ATA is missing.');
    }
    return row;
  });
  if(spec.asset==='USDC'){
    assert.equal(unpackMint(mint,accounts[5],TOKEN_PROGRAM_ID).decimals,6);const token=unpackAccount(source,accounts[4],TOKEN_PROGRAM_ID);
    assert(token.owner.equals(new PublicKey(spec.authority))&&token.mint.equals(mint)&&!token.isFrozen&&token.amount>=2n,'Actual Devnet USDC source is unavailable.');
    bitmapMissingAtas({...spec,recipientPreflight:rows});
  }
  return rows;
}
export async function guardBitmapProbeSignature(connection,spec,bytes){
  const message=Message.from(bytes),transaction=Transaction.populate(message),maximum=probePayoutMaximumDebit(spec);
  const compute=transaction.instructions[0];assert(compute.programId.equals(ComputeBudgetProgram.programId)&&compute.data.length===5&&compute.data[0]===2);
  const plan={...spec.plan,cycle:spec.cycle,receiptMode:'bitmap'},rows=bitmapCanonicalRows({plan,leaves:plan.manifest.leaves,programId:spec.programId,currentAuthority:spec.authority,
    before:{vault:spec.vault,reserve:spec.reserve,tokenProgram:String(TOKEN_PROGRAM_ID)}});
  assert(rewardBatchTransaction(rows,new PublicKey(spec.authority),message.recentBlockhash,compute.data.readUInt32LE(1)).serializeMessage().equals(Buffer.from(bytes)),
    'The unsigned payout differs from the exact approved canonical bitmap group.');
  await readBitmapProbeRecipients(connection,spec,{recheck:true});
  await enforceFeeAndReserve(connection,transaction,spec,maximum);
  const balance=await connection.getBalance(new PublicKey(spec.authority),'finalized');
  const simulated=await connection.simulateTransaction(new VersionedTransaction(message),{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed',accounts:{encoding:'base64',addresses:[spec.authority]}});
  const after=simulated.value?.accounts?.[0]?.lamports;
  assert(simulated.value?.err===null&&Number.isSafeInteger(after)&&balance>=after&&balance-after<=maximum&&after>=3000000000,
    'Bitmap payout unsigned simulation exceeds its retained fee/ATA rent quote or 3 SOL reserve.');
}
export async function loadProbe(path,expectedDigest){
  const bytes=await readFile(path),spec=requireProbeSpec(JSON.parse(bytes));
  assert.equal(sha256(bytes),expectedDigest,'The retained public plan digest differs.');
  assert.equal(await realpath(dirname(resolve(path))),spec.directory,'Plan must remain in its original isolated directory.');
  assert.equal(basename(spec.directory),'funded-reward-worker-crash-'+spec.runId,'Dedicated ledger directory required.');
  assert.equal(spec.plan.id,'reward-worker-crash:'+spec.runId);
  assert.equal(spec.plan.cluster,'devnet');assert.equal(spec.plan.mint,spec.mint);
  assert.equal(spec.plan.manifest.leaves.length,bitmapProbe(spec)?2:1);assert.equal(spec.plan.manifest.asset,spec.asset==='SOL'?'SOL':spec.usdcMint);
  assert.deepEqual(spec.plan.manifest.leaves.map(row=>row.recipient).sort(),(bitmapProbe(spec)?[...spec.recipients]:[spec.recipient]).sort());
  assert(spec.plan.manifest.leaves.every(row=>row.amount===String(BigInt(spec.amount)/BigInt(spec.plan.manifest.leaves.length))));
  assert.equal(spec.plan.manifest.totalAmount,spec.amount);assert.equal(spec.plan.kind,bitmapProbe(spec)?'holder':'creator');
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
  assert.deepEqual(plan.manifest,spec.plan.manifest,'The exact frozen manifest group must remain unchanged.');
  assert.equal(plan.kind,spec.plan.kind);assert.equal(plan.asset,spec.plan.asset);return plan;
}
export async function enforceFeeAndReserve(connection,transaction,spec,maximumDebit){
  const [fee,balance]=await Promise.all([connection.getFeeForMessage(transaction.compileMessage(),'finalized'),
    connection.getBalance(new PublicKey(spec.authority),'finalized')]);
  assert(Number.isSafeInteger(fee?.value)&&fee.value>0&&fee.value<=spec.budget.maximumFeePerTransactionLamports,'Fee exceeds retained quote.');
  assert(Number.isSafeInteger(balance)&&BigInt(balance)-BigInt(maximumDebit)>=3000000000n,'Protected 3 SOL reserve would be breached.');
  return fee.value;
}
export const parseProbeWire=wire=>Transaction.from(Buffer.from(wire));
export async function verifyProbeBitmapPayout({connection,spec,plan}){
  const attempt=bitmapProbeAttempt(plan),tx=await connection.getTransaction(attempt.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
  assert(tx?.meta?.err===null&&tx.transaction.signatures[0]===attempt.signature&&sha256(tx.transaction.message.serialize())===attempt.messageHash);
  const keys=[...(tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys),...(tx.meta.loadedAddresses?.writable||[]),...(tx.meta.loadedAddresses?.readonly||[])];
  assert.equal(tx.transaction.message.header.numRequiredSignatures,1);assert.equal(String(keys[0]),spec.authority);
  for(const balances of [tx.meta.preBalances,tx.meta.postBalances])assert(balances.length===keys.length&&balances.every(n=>Number.isSafeInteger(n)&&n>=0));
  assert(Number.isSafeInteger(tx.meta.fee)&&tx.meta.fee>0);
  const cycle=await connection.getAccountInfo(new PublicKey(spec.cycle),'finalized'),saved=parseCycleFields(cycle);
  assert(cycle?.owner.equals(new PublicKey(spec.programId))&&cycle.data.length===179&&saved?.bitmap);
  for(const[name,value]of Object.entries({vault:spec.vault,root:plan.manifest.root,cycleId:plan.manifest.cycleId,asset:plan.manifest.asset,
    totalAmount:spec.amount,distributedAmount:spec.amount,leafCount:2,cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt}))assert.equal(saved[name],value);
  const members=[];let ataRent=0;
  for(const leaf of plan.manifest.leaves){
    assert(bitmapPaid(saved.bitmap,leaf.index));const proof=rewardPayoutProof(tx,{program:new PublicKey(spec.programId),cycle:new PublicKey(spec.cycle),vault:new PublicKey(spec.vault),manifest:plan.manifest,leaf,bitmap:true});
    assert(proof?.finalized&&proof.balanceDeltaVerified&&proof.signature===attempt.signature&&proof.amountReceived===leaf.amount);
    const index=keys.findIndex(key=>String(key)===leaf.recipient);assert(index>=0);
    assert.equal(tx.meta.postBalances[index]-tx.meta.preBalances[index],spec.asset==='SOL'?Number(leaf.amount):0,'Recipients must receive the exact entitlement and pay no SOL fees.');
    if(spec.asset==='USDC'){
      const ata=getAssociatedTokenAddressSync(new PublicKey(spec.usdcMint),new PublicKey(leaf.recipient),false,TOKEN_PROGRAM_ID),ataIndex=keys.findIndex(key=>key.equals(ata));
      assert(ataIndex>=0);const existed=tx.meta.preTokenBalances?.some(row=>row.accountIndex===ataIndex&&row.mint===spec.usdcMint);
      const deposit=tx.meta.postBalances[ataIndex]-tx.meta.preBalances[ataIndex];
      if(existed)assert.equal(deposit,0,'Unexpected rent for an existing recipient ATA.');
      else{
        assert(spec.recipientPreflight.find(row=>row.recipient===leaf.recipient)?.ataExists===false,'An unquoted recipient ATA was created.');
        assert.equal(tx.meta.preBalances[ataIndex],0);assert.equal(deposit,spec.budget.rents.find(row=>row.bytes===165).lamports,'Recipient ATA rent differs from the retained quote.');ataRent+=deposit;
      }
    }
    members.push({recipient:leaf.recipient,amount:leaf.amount,signature:attempt.signature,messageHash:attempt.messageHash,vaultDebitVerified:true,recipientCreditVerified:true});
  }
  assert.equal(tx.meta.preBalances[0]-tx.meta.postBalances[0],tx.meta.fee+ataRent,'Bitmap payout must pay only its exact transaction fee and quoted recipient ATA rent.');
  const legacy=plan.manifest.leaves.map(leaf=>rewardAddresses({programId:spec.programId,authority:spec.authority,mint:spec.mint,cycleId:plan.manifest.cycleId,recipient:leaf.recipient}).payment);
  const accounts=await connection.getMultipleAccountsInfo(legacy,'finalized');assert(accounts.length===2&&accounts.every(account=>account===null),'Bitmap must not create legacy payment accounts.');
  return{signature:attempt.signature,messageHash:attempt.messageHash,cycleBytes:179,recipientAtaRentLamports:String(ataRent),legacyPaymentRentLamports:'0',recipientFeesLamports:'0',members};
}
