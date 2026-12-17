import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,TransactionInstruction,ComputeBudgetProgram,PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {prepareWalletPaidClaim} from '../server/wallet-paid-claim.mjs';
import {appSignFirst,completeAppFirst,withoutAppSignatures,preparedClaimLanded,preparedClaimReplaceable,appFirstClaimRequest,digest} from '../server/app-first-claim.mjs';

const wallet=Keypair.generate(),authority=Keypair.generate(),program=new PublicKey('9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf');
const blockhash=Keypair.generate().publicKey.toBase58();
const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:60000}),
 new TransactionInstruction({programId:program,keys:[{pubkey:authority.publicKey,isSigner:true,isWritable:true},{pubkey:wallet.publicKey,isSigner:false,isWritable:true}],data:Buffer.from([1,2,3])})];
const simulating=(err=null)=>({simulated:0,async simulateTransaction(){this.simulated++;return{context:{slot:10},value:{err}};}});
const unsigned=()=>Transaction.from(Buffer.from(prepareWalletPaidClaim({instructions,wallet:wallet.publicKey.toBase58(),blockhash}),'base64'));
const walletSigns=base64=>{const tx=Transaction.from(Buffer.from(base64,'base64'));tx.partialSign(wallet);return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');};
const prepare=()=>appSignFirst({connection:simulating(),transaction:unsigned(),signers:[authority],slot:100,lastValidBlockHeight:500});

test('the app signs first and the wallet signs last; nothing else is signed after approval',async()=>{
 const {transaction,presign}=await prepare();
 const shown=Transaction.from(Buffer.from(transaction,'base64'));
 assert.equal(shown.signatures[0].signature,null,'wallet slot is empty when shown');
 assert.ok(shown.signatures[1].signature,'app signature is already present');
 assert.equal(presign.wallet,wallet.publicKey.toBase58());assert.equal(presign.slot,100);
 const done=completeAppFirst({signed:walletSigns(transaction),presign});
 assert.ok(done.transaction.verifySignatures());assert.equal(done.messageHash,presign.messageHash);
 assert.equal(done.signature,bs58.encode(done.transaction.signature));
});

test('a wallet that drops the app signature is completed from the stored one',async()=>{
 const {transaction,presign}=await prepare();
 const stripped=withoutAppSignatures(walletSigns(transaction),[authority.publicKey.toBase58()]);
 assert.ok(completeAppFirst({signed:stripped,presign}).transaction.verifySignatures());
});

test('a changed, unsigned or forged approval is refused',async()=>{
 const {transaction,presign}=await prepare();
 const changed=Transaction.from(Buffer.from(transaction,'base64'));changed.recentBlockhash=Keypair.generate().publicKey.toBase58();changed.signatures.forEach(s=>{s.signature=null;});changed.partialSign(wallet);
 assert.throws(()=>completeAppFirst({signed:changed.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),presign}),e=>e.code==='WALLET_CLAIM_CHANGED');
 assert.throws(()=>completeAppFirst({signed:transaction,presign}),e=>e.status===403);
 const forged=Transaction.from(Buffer.from(transaction,'base64'));forged.signatures[0].signature=Buffer.alloc(64,7);
 assert.throws(()=>completeAppFirst({signed:forged.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),presign}));
});

test('the app does not sign when simulation fails',async()=>{
 await assert.rejects(appSignFirst({connection:simulating({InstructionError:[1,'Custom']}),transaction:unsigned(),signers:[authority],slot:1,lastValidBlockHeight:500}),e=>e.code==='CLAIM_SIMULATION_FAILED');
});

test('a prepared claim is replaced only when expired and absent from the wallet history',async()=>{
 const {transaction,presign}=await prepare();
 const done=completeAppFirst({signed:walletSigns(transaction),presign});
 const chain=({finalized,confirmed,rows=[],landed=null})=>({
  isBlockhashValid:async(_h,{commitment})=>({value:commitment==='finalized'?finalized:confirmed}),
  getSignaturesForAddress:async()=>rows,
  getTransaction:async signature=>signature===landed?{slot:150,meta:{err:null},transaction:{message:done.transaction.compileMessage()}}
   :{slot:150,meta:{err:null},transaction:{message:new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(...instructions).compileMessage()}}});
 assert.deepEqual(await preparedClaimReplaceable(chain({finalized:true,confirmed:true}),presign),{replaceable:false,reason:'still-valid'});
 assert.deepEqual(await preparedClaimReplaceable(chain({finalized:false,confirmed:true}),presign),{replaceable:false,reason:'still-valid'});
 assert.deepEqual(await preparedClaimReplaceable(chain({finalized:false,confirmed:false,rows:[{signature:'other',slot:150}]}),presign),{replaceable:true});
 const landed=await preparedClaimReplaceable(chain({finalized:false,confirmed:false,rows:[{signature:'x',slot:160},{signature:'claim',slot:150}],landed:'claim'}),presign);
 assert.equal(landed.reason,'landed');assert.equal(landed.landed.signature,'claim');
 // Rows older than the preparation slot are never fetched.
 let fetched=0;const old={...chain({finalized:false,confirmed:false,rows:[{signature:'old',slot:50}]}),getTransaction:async()=>{fetched++;return null;}};
 assert.equal(await preparedClaimLanded(old,presign),null);assert.equal(fetched,0);
 // A full page that never reaches the preparation slot cannot prove absence.
 const busy=chain({finalized:false,confirmed:false,rows:Array.from({length:100},(_,n)=>({signature:'s'+n,slot:200}))});
 await assert.rejects(preparedClaimLanded(busy,presign),e=>e.retryable===true);
});

test('the claim request is co-signed and marked so the browser keeps its blockhash',async()=>{
 const connection={...simulating(),getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:900}),getSlot:async()=>77,
  getBalance:async()=>5_000_000_000,getFeeForMessage:async()=>({value:10000}),getMinimumBalanceForRentExemption:async()=>890880};
 const {response:[status,body],presigns}=await appFirstClaimRequest({claimRead:read=>read({connection}),wallet:wallet.publicKey.toBase58(),instructions,signers:[authority],details:{mint:'m'}});
 assert.equal(status,202);assert.equal(body.status,'awaiting-wallet-signature');assert.equal(body.authorityPresigned,true);
 assert.equal(body.lastValidBlockHeight,900);assert.equal(presigns.length,1);assert.equal(presigns[0].slot,77);
 const tx=Transaction.from(Buffer.from(body.transaction,'base64'));
 assert.equal(digest(tx.serializeMessage()),presigns[0].messageHash);
 assert.ok(completeAppFirst({signed:walletSigns(body.transaction),presign:presigns[0]}).transaction.verifySignatures());
});
