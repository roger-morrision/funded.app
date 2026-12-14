import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';
import {Keypair,Transaction} from '@solana/web3.js';
import {buildRewardManifest} from '../reward-merkle.js';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
import {xWalletContext,xWalletStageTransaction} from '../server/x-wallet-reward-proof.mjs';
import {createXWalletRewardTransport} from '../server/x-wallet-reward-transport.mjs';

const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
async function fixture(t){
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network.'));
 const authority=pair(33),wallet=pair(38),program=pair(1).publicKey,mint=pair(3).publicKey;
 const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:[{recipient:String(wallet.publicKey),amount:'200000'}]});
 const plan={id:'direct:x:source',kind:'x',cluster:'devnet',mint:String(mint),asset:'SOL',sourceId:'source',fundingSignature:'original-finalized-funding',cutoffAt:1000,payoutAt:1000,manifest,
  feePayerMode:'recipient-wallet-v1',xClaim:{wallet:String(wallet.publicKey),userId:'synthetic-X-owner',sourceHash:'b'.repeat(64)}};
 const context=xWalletContext(plan,{programId:String(program),authority:String(authority.publicKey),programDataSha256:'c'.repeat(64)});
 const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'x-wallet-transport-'));t.after(async()=>{const actual=await realpath(dir);assert.equal(dirname(actual),base);await rm(actual,{recursive:true});});
 const store=createAutomaticRewardStore(join(dir,'ledger.json'));await store.transaction(s=>{s.schedules[plan.id]=structuredClone(plan);});
 const f={plan,context,store,authority,wallet,clock:100000,signs:0,sends:0,latest:0,requests:[],valid:true,current:true};
 const connection={getGenesisHash:async()=>context.genesisHash,getSlot:async()=>600,getLatestBlockhash:async()=>{f.latest++;return{blockhash:String(pair(91).publicKey),lastValidBlockHeight:1000};},
  getBlockHeight:async()=>900,isBlockhashValid:async()=>({context:{slot:600},value:f.valid}),getFeeForMessage:async(_message,commitment)=>{assert.equal(commitment,'confirmed','Real SDK fee API accepts a commitment string.');return{context:{slot:600},value:10000};},
  getBalance:async()=>4000000000,getMinimumBalanceForRentExemption:async size=>size===0?1:1000,
  simulateTransaction:async()=>({context:{slot:600},value:{err:null}}),getSignatureStatuses:async()=>({context:{slot:600},value:[null]}),getTransaction:async()=>null,
  sendRawTransaction:async bytes=>{f.sends++;const tx=Transaction.from(bytes);assert(tx.verifySignatures());assert.equal(String(tx.feePayer),String(wallet.publicKey));const a=(await store.read()).schedules[plan.id].xWalletAttempts.payout;assert.equal(a.state,'signed');assert.equal(a.transactionBase64,Buffer.from(bytes).toString('base64'));f.wire=Buffer.from(bytes);throw Error('Synthetic lost ACK');}};
 const signer={publicKey:authority.publicKey,remoteSign:async message=>{f.signs++;const {default:nacl}=await import('tweetnacl');return nacl.sign.detached(message,authority.secretKey);}};
 const requestApproval=async request=>{f.requests.push(request);return undefined;};
 const options={connection,store,plan,context,authority:signer,now:()=>f.clock,assertCurrent:async()=>{assert(f.current,'Synthetic current source changed.');},requestApproval};
 f.connection=connection;f.options=options;f.make=overrides=>createXWalletRewardTransport({...options,...overrides});
 f.transaction=xWalletStageTransaction({plan,context,phase:'payout'});return f;
}

test('X transport requests an explicit exact fee-bound wallet approval and signs nothing without it',async t=>{
 const f=await fixture(t),transport=f.make();await assert.rejects(transport.send(f.transaction),e=>e.code==='X_WALLET_APPROVAL_REQUIRED'&&e.data.feePayer===f.context.wallet&&e.data.maximumNetworkFeeLamports==='5010000'&&e.data.authorityAccountRentLamports==='1000');
 assert.equal(f.signs,0);assert.equal(f.sends,0);assert.equal(f.requests.length,1);
});
test('full two-signature original is durable before lost ACK and restart cannot sign resend or replace it',async t=>{
 const f=await fixture(t);await assert.rejects(f.make().send(f.transaction));const request=f.requests[0],tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(f.wallet);
 const signed=tx.serialize({requireAllSignatures:false}).toString('base64');
 await assert.rejects(f.make({requestApproval:async()=>({walletApprovalId:request.walletApprovalId,walletSignedTransaction:signed})}).send(f.transaction),e=>e.code==='X_WALLET_ORIGINAL_PENDING');
 assert.equal(f.signs,1);assert.equal(f.sends,1);const first=(await f.store.read()).schedules[f.plan.id].xWalletAttempts.payout;
 const restarted=f.make({authority:{publicKey:f.authority.publicKey,remoteSign:async()=>assert.fail('No replacement signature.')},requestApproval:async()=>assert.fail('No replacement approval.')});
 await assert.rejects(restarted.send(f.transaction),e=>e.code==='X_WALLET_ORIGINAL_PENDING');
 const after=(await f.store.read()).schedules[f.plan.id].xWalletAttempts.payout;assert.equal(after.transactionBase64,first.transactionBase64);assert.equal(f.sends,1);assert.equal(f.latest,1);
});
test('different phase approval or expired blockhash reaches zero authority signatures',async t=>{
 const f=await fixture(t);await assert.rejects(f.make().send(f.transaction));const request=f.requests[0],tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(f.wallet);
 const input={walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};
 await assert.rejects(f.make({requestApproval:async()=>({...input,walletApprovalId:'d'.repeat(64)})}).send(f.transaction));assert.equal(f.signs,0);
 f.valid=false;await assert.rejects(f.make({requestApproval:async()=>input}).send(f.transaction));assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('post-sign stale facts preserve the full exact original before refusing physical transport',async t=>{
 const f=await fixture(t);await assert.rejects(f.make().send(f.transaction));const request=f.requests[0],tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(f.wallet);
 const signed=tx.serialize({requireAllSignatures:false}).toString('base64'),originalSign=f.options.authority.remoteSign;
 await assert.rejects(f.make({authority:{publicKey:f.authority.publicKey,remoteSign:async(...args)=>{const s=await originalSign(...args);f.clock+=31000;return s;}},requestApproval:async()=>({walletApprovalId:request.walletApprovalId,walletSignedTransaction:signed})}).send(f.transaction),/facts expired/);
 const original=(await f.store.read()).schedules[f.plan.id].xWalletAttempts.payout;
 assert.equal(original.state,'signed');assert(Transaction.from(Buffer.from(original.transactionBase64,'base64')).verifySignatures());assert.equal(f.signs,1);assert.equal(f.sends,0);
});

test('failed exact simulation and failed signing-reservation persistence both stop before authority signature',async t=>{
 const f=await fixture(t);await assert.rejects(f.make().send(f.transaction));const request=f.requests[0],tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(f.wallet);
 const input={walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};
 f.connection.simulateTransaction=async()=>({context:{slot:600},value:{err:{InstructionError:[0,'SyntheticFailure']}}});
 await assert.rejects(f.make({requestApproval:async()=>input}).send(f.transaction),/simulation failed/);assert.equal(f.signs,0);assert.equal(f.sends,0);
 f.connection.simulateTransaction=async()=>({context:{slot:600},value:{err:null}});
 const failingStore={read:()=>f.store.read(),transaction:fn=>f.store.transaction(s=>{const result=fn(s);if(s.schedules[f.plan.id].xWalletAttempts?.payout?.state==='signing')throw Error('Synthetic fsync failure');return result;})};
 await assert.rejects(f.make({store:failingStore,requestApproval:async()=>input}).send(f.transaction),/fsync failure/);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
test('invalid authority signer output is retained as the exact original bytes before refusal and never transported or replaced',async t=>{
 const f=await fixture(t);await assert.rejects(f.make().send(f.transaction));const request=f.requests[0],tx=Transaction.from(Buffer.from(request.transaction,'base64'));tx.partialSign(f.wallet);
 const input={walletApprovalId:request.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};
 await assert.rejects(f.make({authority:{publicKey:f.authority.publicKey,remoteSign:async()=>{f.signs++;return new Uint8Array(64);}},requestApproval:async()=>input}).send(f.transaction));
 const original=(await f.store.read()).schedules[f.plan.id].xWalletAttempts.payout;
 assert.equal(typeof original.transactionBase64,'string','Even a bad signer result must retain actual original bytes, not only a signing marker.');
 assert.equal(Transaction.from(Buffer.from(original.transactionBase64,'base64')).verifySignatures(),false);assert.equal(f.signs,1);assert.equal(f.sends,0);
 await assert.rejects(f.make({authority:{publicKey:f.authority.publicKey,remoteSign:async()=>assert.fail('No replacement.')},requestApproval:async()=>assert.fail('No replacement approval.')}).send(f.transaction));assert.equal(f.sends,0);
});
