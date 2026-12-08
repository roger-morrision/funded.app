import assert from 'node:assert/strict';import bs58 from 'bs58';
import {PublicKey,Transaction,SystemProgram} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,createCloseAccountInstruction,NATIVE_MINT,unpackAccount,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const units=v=>{assert(typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v));return BigInt(v);};
const safe=v=>{assert(Number.isSafeInteger(v)&&v>=0,'Exact native metadata is required.');return BigInt(v);};
const keys=tx=>(tx.transaction.message.accountKeys||tx.transaction.message.staticAccountKeys).map(k=>new PublicKey(k));
export function cleanupSellAmount(raw,decimals){
 const n=units(raw);assert(n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)&&Number.isSafeInteger(decimals)&&decimals>=0&&decimals<=9);
 const value=Number(n)/10**decimals;assert.equal(BigInt(Math.round(value*10**decimals)),n,'Full token amount cannot round-trip through the production API.');return value;
}
export function verifiedEmptyCleanupAta({info,mint,wallet,tokenProgram}){
 const asset=new PublicKey(mint),owner=new PublicKey(wallet),program=new PublicKey(tokenProgram);assert([String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(String(program)));
 const ata=getAssociatedTokenAddressSync(asset,owner,false,program);assert(info?.owner?.equals(program)&&info.executable===false);
 const account=unpackAccount(ata,info,program);assert(account.mint.equals(asset)&&account.owner.equals(owner)&&account.amount===0n&&account.isInitialized&&!account.isFrozen);
 assert(!account.closeAuthority||account.closeAuthority.equals(owner));assert(!account.isNative);return {ata,rentLamports:String(safe(info.lamports))};
}
export function verifyCleanupBaseReceipt({row,tx,status}){
 assert(tx?.meta&&status?.confirmationStatus==='finalized'&&status.err===null&&tx.meta.err===null&&Number.isSafeInteger(tx.slot)&&tx.slot>0&&status.slot===tx.slot);
 const saved=Transaction.from(Buffer.from(row.transactionBase64,'base64'));assert(saved.verifySignatures()&&saved.signatures.length===1&&String(saved.feePayer)===row.wallet);
 assert.equal(bs58.encode(saved.signature),row.signature);assert.deepEqual(tx.transaction.signatures,[row.signature]);assert(tx.transaction.message.serialize().equals(saved.serializeMessage()));
 const addresses=keys(tx);assert(tx.meta.preBalances?.length===addresses.length&&tx.meta.postBalances?.length===addresses.length);
 tx.meta.preBalances.forEach(safe);tx.meta.postBalances.forEach(safe);const fee=safe(tx.meta.fee),delta=safe(tx.meta.postBalances[0])-safe(tx.meta.preBalances[0]);
 return {signature:row.signature,finalized:true,slot:tx.slot,networkFeeLamports:String(fee),payerNativeDeltaLamports:String(delta),saved,addresses};
}
export async function verifyCleanupSellReceipt({row,tx,status,verifyAppFee}){
 const base=verifyCleanupBaseReceipt({row,tx,status}),mint=new PublicKey(row.mint),wallet=new PublicKey(row.wallet),token=new PublicKey(row.tokenProgram);
 const ata=getAssociatedTokenAddressSync(mint,wallet,false,token);assert.equal(String(ata),row.ata);const index=base.addresses.findIndex(k=>k.equals(ata));assert(index>=0);
 const read=rows=>{assert(Array.isArray(rows));const matches=rows.filter(v=>v.accountIndex===index);assert.equal(matches.length,1);const v=matches[0];
  assert(v.mint===row.mint&&v.owner===row.wallet&&v.programId===row.tokenProgram&&v.uiTokenAmount?.decimals===row.decimals);return units(v.uiTokenAmount.amount);};
 assert.equal(read(tx.meta.preTokenBalances),units(row.tokenAmountRaw));assert.equal(read(tx.meta.postTokenBalances),0n);
 const credit=BigInt(base.payerNativeDeltaLamports);assert(credit>0n&&credit>=units(row.minimumNetLamports),'Sale does not prove its positive minimum net SOL credit.');
 assert(row.quote?.side==='sell'&&row.quote.mint===row.mint&&row.quote.trader===row.wallet&&row.quote.quoteMint===String(NATIVE_MINT)&&row.quote.tradeBps===100);
 const app=await verifyAppFee(row.quote,row.signature);assert(app?.finalized===true&&app.balanceDeltaVerified===true&&app.signature===row.signature);
 return {signature:row.signature,finalized:true,slot:tx.slot,netCreditLamports:String(credit),tokenDebitRaw:row.tokenAmountRaw,networkFeeLamports:base.networkFeeLamports,appFeeLamports:row.quote.feeRaw};
}
export function verifyCleanupRefundReceipt({row,tx,status}){
 const base=verifyCleanupBaseReceipt({row,tx,status}),wallet=new PublicKey(row.wallet),funder=new PublicKey(row.funder),mint=new PublicKey(row.mint),program=new PublicKey(row.tokenProgram);
 const ata=getAssociatedTokenAddressSync(mint,wallet,false,program);assert.equal(String(ata),row.ata);const instructions=[createCloseAccountInstruction(ata,funder,wallet,[],program),
  SystemProgram.transfer({fromPubkey:wallet,toPubkey:funder,lamports:Number(units(row.refundLamports))})];
 const expected=new Transaction({feePayer:wallet,recentBlockhash:base.saved.recentBlockhash}).add(...instructions);assert(expected.serializeMessage().equals(base.saved.serializeMessage()),'Refund contains an unexpected account or instruction.');
 const ai=base.addresses.findIndex(k=>k.equals(ata)),fi=base.addresses.findIndex(k=>k.equals(funder));assert(ai>0&&fi>0);
 const rent=units(row.rentLamports),refund=units(row.refundLamports),fee=BigInt(base.networkFeeLamports);assert(rent>0n&&refund>0n);
 assert.equal(safe(tx.meta.preBalances[ai]),rent);assert.equal(safe(tx.meta.postBalances[ai]),0n);assert.equal(safe(tx.meta.postBalances[0]),0n);
 assert.equal(safe(tx.meta.preBalances[0]),refund+fee);assert.equal(safe(tx.meta.postBalances[fi])-safe(tx.meta.preBalances[fi]),refund+rent);
 return {signature:row.signature,finalized:true,slot:tx.slot,networkFeeLamports:String(fee),funderCreditLamports:String(refund+rent),returnedRentLamports:String(rent),nativeRefundLamports:String(refund)};
}
export function validateCleanupState(state){
 assert(plain(state)&&state.version===1&&typeof state.mint==='string'&&typeof state.wallet==='string'&&plain(state.actions),'Cleanup requires a plain durable envelope.');
 const signatures=new Set();for(const [label,row] of Object.entries(state.actions)){
  assert(/^(sell|close-refund|sell-setup:[a-f0-9]{64})$/.test(label)&&plain(row)&&row.label===label&&typeof row.attempted==='boolean'&&row.wallet===state.wallet&&row.mint===state.mint);
  assert(typeof row.signature==='string'&&!signatures.has(row.signature));signatures.add(row.signature);
  const bytes=Buffer.from(row.transactionBase64,'base64'),tx=Transaction.from(bytes);assert(bytes.toString('base64')===row.transactionBase64&&bytes.length<=1232&&tx.verifySignatures()&&tx.signatures.length===1&&String(tx.feePayer)===state.wallet&&bs58.encode(tx.signature)===row.signature);
  const fee=units(row.networkFeeCapLamports),charge=units(row.budgetChargeLamports);assert(fee>0n&&fee<=50000n);
  assert.equal(charge,label==='close-refund'?fee:fee+3000000n+(label==='sell'?units(row.quote?.feeRaw):0n),'Cleanup budget charge differs from its frozen quote and rent bound.');
 }
 assert.deepEqual(state,JSON.parse(JSON.stringify(state)),'Cleanup JSON must preserve every wire and field exactly.');return state;
}
export function createCleanupJournal({state,save,read}){
 validateCleanupState(state);
 const disk=async()=>{validateCleanupState(state);const saved=validateCleanupState(await read());assert.deepEqual(saved,state,'Cleanup disk journal differs from memory.');};
 return {async prepare(label,build){
  validateCleanupState(state);await disk();assert(!Object.hasOwn(state.actions,label),'This cleanup action already has an original signature; replacement is forbidden.');
  if(label.startsWith('sell-setup:'))assert(!Object.hasOwn(state.actions,'sell'),'Setup cannot follow the approved sell.');
  if(label==='close-refund')assert(state.actions.sell?.proof?.finalized===true,'A full sell proof is required before closing and refunding.');
  for(const row of Object.values(state.actions))assert(row.proof?.finalized===true,'An earlier cleanup original still needs reconciliation.');
  const built=await build();state.actions[label]={...built,label,attempted:false};validateCleanupState(state);await save();await disk();return state.actions[label];
 },async patch(label,fields){validateCleanupState(state);await disk();const row=state.actions[label];assert(row);const signature=row.signature,wire=row.transactionBase64;Object.assign(row,fields);assert(row.signature===signature&&row.transactionBase64===wire);validateCleanupState(state);await save();await disk();},
 async beforeSend(signature,wire){validateCleanupState(state);await disk();const row=Object.values(state.actions).find(v=>v.signature===signature);assert(row&&row.transactionBase64===Buffer.from(wire).toString('base64'));
  row.attempted=true;await save();await disk();},async proveAll(prove){validateCleanupState(state);await disk();for(const [label,row] of Object.entries(state.actions)){
   assert(row.attempted,'Signed but unsubmitted cleanup original requires operator reconciliation.');const proof=await prove(row);assert(proof?.signature===row.signature&&proof.finalized===true&&Number.isSafeInteger(proof.slot)&&proof.slot>0);await this.patch(label,{proof});
  }},async verifyDisk(){await disk();}};
}
