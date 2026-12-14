// Synthetic native bank and deterministic test keys only. No RPC or custody.
import assert from 'node:assert/strict';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {createPayoutFixture} from '../readiness/reward-payout-fixture-core.mjs';
import {devnetPayoutContext} from '../readiness/devnet-payout-context.mjs';
import {buildRewardManifest} from '../../reward-merkle.js';
import {buildCustodyRewardTransaction,deriveCustodyRewardIntent} from '../../server/custody-native-reward-adapter.mjs';
export function custodyNativeRewardFixture(){
 const f=createPayoutFixture(devnetPayoutContext()),signer=Keypair.fromSeed(new Uint8Array(32).fill(33)),transactions=new Map();
 const manifest=buildRewardManifest({cycleId:f.plan.manifest.cycleId,asset:'SOL',allocations:[{recipient:String(f.recipient),amount:'200'}]});
 f.plan={...f.plan,kind:'holder',manifest};f.leaf=manifest.leaves[0];f.rows.delete(String(f.payment(f.paidLeaf)));f.rows.delete(String(f.payment(f.leaf)));
 const cycle=f.rows.get(String(f.cycle)).data;Buffer.from(manifest.root,'hex').copy(cycle,72);cycle.writeBigUInt64LE(200n,136);cycle.writeBigUInt64LE(0n,144);cycle.writeUInt32LE(1,168);
 f.connection.isBlockhashValid=async()=>({context:{slot:f.slot},value:true});f.connection.getBlockHeight=async()=>1000;
 f.connection.getTransaction=async signature=>transactions.get(signature)||null;
 f.connection.getSignatureStatuses=async signatures=>({context:{slot:f.slot},value:signatures.map(s=>transactions.has(s)?{slot:f.slot,err:null,confirmationStatus:'finalized'}:null)});
 f.connection.sendRawTransaction=async()=>assert.fail('This engineering bank is landed explicitly, never physically transported.');
 const balance=address=>f.rows.get(String(address))?.lamports??f.balances.get(String(address))??0;
 const delta=(address,amount)=>{const row=f.rows.get(String(address));if(row)row.lamports+=amount;else f.balances.set(String(address),balance(address)+amount);};
 function preparation(phase,{generationId='offline-custody',generationIdentityDigest='a'.repeat(64),sourceHash='b'.repeat(64)}={}){
  const input={cluster:'devnet',programId:String(f.program),programDataSha256:f.release.programDataSha256,mint:String(f.mint),blockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(91)).publicKey),lastValidBlockHeight:2000,plan:structuredClone(f.plan),...(phase==='payout'?{leaf:f.leaf}:{leaves:[f.leaf]})};
  const request={version:1,generationId,generationIdentityDigest,genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',authority:String(f.operator),family:'reward',sources:[{kind:'protected-v3-launch',mint:String(f.mint),sourceHash}],receivingWallets:phase==='payout'?[f.leaf.recipient]:[],adapter:{kind:`reward-${phase}-v1`,input}};
  Object.assign(request,deriveCustodyRewardIntent({request}));
  const before={vault:String(f.vault),reserve:String(f.reserve),cycle:String(f.cycle),payment:String(f.payment(f.leaf)),originalAuthority:String(f.original),tokenProgram:null,record:{reserved:cycle[173]===1},receipts:[{address:String(f.payment(f.leaf))}]};
  const transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority:request.authority,before});request.transactionBase64=transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');return{request,transaction};
 }
 function land(transactionBase64,phase){
  const transaction=Transaction.from(Buffer.from(transactionBase64,'base64'));assert(transaction.verifySignatures());const signature=bs58.encode(transaction.signature),message=transaction.compileMessage(),pre=message.accountKeys.map(balance);
  delta(f.operator,-5000);
  if(phase==='payout'){
   assert.equal(cycle.readBigUInt64LE(144),0n);assert(!f.rows.has(String(f.payment(f.leaf))));delta(f.operator,-1000);delta(f.vault,-200);delta(f.recipient,200);f.rows.set(String(f.payment(f.leaf)),f.receipt(f.leaf));cycle.writeBigUInt64LE(200n,144);f.rows.get(String(f.reserve)).data.writeBigUInt64LE(41n,72);f.plan.payments[f.leaf.recipient]={status:'paid',signature,amount:'200',finalized:true,balanceDeltaVerified:true};
  }else{
   assert.equal(phase,'cleanup');assert.equal(cycle.readBigUInt64LE(144),200n);const receipt=f.rows.get(String(f.payment(f.leaf)));assert(receipt);delta(f.operator,receipt.lamports);f.rows.delete(String(f.payment(f.leaf)));cycle[173]=0;
  }
  const native={slot:f.slot,blockTime:200010,transaction:{message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:message.accountKeys.map(balance)}};transactions.set(signature,native);return{signature,native};
 }
 return{...f,signer,transactions,preparation,land};
}
