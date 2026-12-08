import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Transaction,PublicKey} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
const amount=value=>{assert(/^(0|[1-9]\d*)$/.test(String(value)));return BigInt(value);};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function assertMaps(state){assert(plain(state)&&plain(state.wires)&&(!Object.hasOwn(state,'completed')||plain(state.completed)),'Runner recovery maps must be plain objects.');
 for(const row of Object.values(state.wires))assert(plain(row),'Runner original row is malformed.');}
function labelFor(transaction){
 assert(transaction.instructions.length>0);
 if(!transaction.instructions.every(ix=>ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)))return 'buy:trade';
 const identity=transaction.instructions.map(ix=>({program:String(ix.programId),keys:ix.keys.map(k=>({key:String(k.pubkey),signer:k.isSigner,writable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')}));
 return 'buy:setup:'+createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
// A production submitTrade provider can be invoked for setup and main trade.
// Each action has its own durable original; all setup costs share one buy cap.
export function createCommunityBuySigner({state,wallet,save,simulate,sign,finalizeOriginal}){
 assertMaps(state);const payer=new PublicKey(wallet);
 return {async signTransaction(transaction){
  assertMaps(state);
  assert(transaction.feePayer?.equals(payer));const label=labelFor(transaction),before=transaction.serializeMessage();
  const originals=Object.values(state.wires).filter(row=>row.label?.startsWith('buy:'));
  assert(!originals.some(row=>row.label===label),'This action already has an original signature; never prepare a replacement.');
  assert(!originals.some(row=>row.label==='buy:trade'),'The approved main trade already has an original signature.');
  for(const row of originals){assert(row.attempted,'A signed but unsubmitted setup requires original reconciliation.');await finalizeOriginal(row.signature);
   assert(Number.isSafeInteger(row.finalizedSlot)&&row.finalizedSlot>0&&row.payerDebitLamports!==undefined,'An original setup needs exact finalized native debit proof.');}
  const simulated=await simulate(transaction);assert(Number.isSafeInteger(simulated)&&simulated>=0,'Safe actual unsigned simulation debit required.');
  const spent=originals.reduce((n,row)=>n+amount(row.payerDebitLamports),0n);
  assert(spent+BigInt(simulated)<=375350000n,'Setup and main trade exceed the shared approved buy debit cap.');
  if(label.startsWith('buy:setup:'))assert(spent+BigInt(simulated)<=3000000n,'Setup exceeds the approved cumulative rent cap.');
  assertMaps(state);const signed=Transaction.from((await sign(transaction)).serialize());
  assert(signed.verifySignatures()&&signed.signatures.length===1&&signed.feePayer.equals(payer)&&signed.serializeMessage().equals(before),'Signer changed the reviewed QA transaction.');
  const signature=bs58.encode(signed.signature);assert(!Object.hasOwn(state.wires,signature));
  state.wires[signature]={signature,label,payer:String(payer),transactionBase64:signed.serialize().toString('base64'),blockhash:signed.recentBlockhash,
   maximumDebitLamports:String(simulated),attempted:false};await save();return signed;
 }};
}
export async function releaseReconciledRunnerLock({state,prove,remove}){
 assertMaps(state);
 for(const row of Object.values(state.wires)){assert(row.attempted,'A signed but unsubmitted original cannot unlock recovery.');await prove(row.signature);}
 await remove();
}
export async function recoverCommunityStageCompletions({state,recordBuy,save}){
 assertMaps(state);
 const originals=Object.values(state.wires);state.completed||={};
 for(const label of ['fund','buy:trade','migrate-capture']){
  const rows=originals.filter(row=>row.label===label);assert(rows.length<=1,'Multiple original stage signatures require operator investigation.');
  if(!rows.length)continue;const row=rows[0];assert(row.attempted&&Number.isSafeInteger(row.finalizedSlot)&&row.finalizedSlot>0,'Stage recovery requires the original finalized proof.');
  if(label==='buy:trade'){
   assert(typeof row.quoteId==='string'&&row.quoteId,'Original main trade quote identity is required for receipt recovery.');
   const recorded=await recordBuy(row);assert(recorded?.finalized===true&&recorded.signature===row.signature,'Original trade receipt remains unverified.');state.completed.buy=row.signature;
  }else state.completed[label==='fund'?'fund':'migration']=row.signature;
 }
 await save();
}
