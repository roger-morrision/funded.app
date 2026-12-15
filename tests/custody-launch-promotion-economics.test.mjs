import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {PublicKey,TransactionMessage,VersionedTransaction,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {verifyPromotionNativeEconomics} from '../server/custody-launch-promotion-consent.mjs';
import {decodeCustodyWire} from '../server/custody-native-costs.mjs';
const api=await import('../server/custody-launch-promotion-economics.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

async function fixture(t,serviceRecipient='distinct',launchLamports='0'){
 const f=custodyPromotionBuildFixture(t,{launchLamports,serviceRecipient}),built=await buildCustodyPromotionLaunchTransaction(f.options),encoded=Buffer.from(built.transaction.serialize()).toString('base64'),wire=decodeCustodyWire(encoded),loaded=built.transaction.message.resolveAddressTableLookups([f.state.table]);
 const request={mint:String(f.mint.publicKey),preparationId:'12345678-1234-4123-8123-123456789abc',serviceQuoteId:f.options.quote.id,promotionQuoteId:f.options.promotionQuote.id,transactionBase64:encoded,registration:built.registration,lastValidBlockHeight:built.lastValidBlockHeight};
 const keys=[...wire.transaction.message.staticAccountKeys.map(String),...loaded.writable.map(String),...loaded.readonly.map(String)],networkFee=10000,amount=Number(launchLamports),business=1000;
 const row={request,economics:{creatorDebitLamports:String(networkFee+amount+business),networkFeeLamports:String(networkFee),treasuryCreditLamports:launchLamports}},pre=keys.map(()=>2000000),post=[...pre];pre[0]=post[0]=10000000000;post[0]-=networkFee+amount+business;
 const treasury=keys.indexOf(f.options.quote.recipient),authority=keys.indexOf(f.pins.authority),beneficiary=serviceRecipient==='pump-fee-recipient'?treasury:keys.indexOf(request.mint);
 post[beneficiary]+=business;if(amount)post[treasury]+=amount;
 const tx={transaction:{message:wire.transaction.message},meta:{err:null,fee:networkFee,preBalances:pre,postBalances:post,loadedAddresses:loaded}};
 return{...f,request,row,keys,tx,authority,treasury};
}

test('paid zero SOL native economics ignores absent or aliased treasury deltas and preserves exact authority and conservation',async t=>{
 for(const recipient of ['distinct','authority','pump-fee-recipient']){
  const f=await fixture(t,recipient);if(recipient==='distinct')assert.equal(f.treasury,-1);if(recipient==='authority')assert.equal(f.treasury,f.authority);
  if(recipient==='pump-fee-recipient')assert(f.tx.meta.postBalances[f.treasury]>f.tx.meta.preBalances[f.treasury]);
  verifyPromotionNativeEconomics(f.row,f.tx,f.keys,{authority:f.pins.authority});
  for(const fault of ['authority','conservation','creator-cap','nonzero-credit']){
   const meta={...f.tx.meta,preBalances:[...f.tx.meta.preBalances],postBalances:[...f.tx.meta.postBalances]},row=structuredClone(f.row);
   if(fault==='authority'){meta.postBalances[f.authority]--;meta.postBalances[f.keys.indexOf(row.request.mint)]++;}
   if(fault==='conservation')meta.postBalances[f.keys.indexOf(row.request.mint)]++;
   if(fault==='creator-cap')row.economics.creatorDebitLamports='1';if(fault==='nonzero-credit')row.economics.treasuryCreditLamports='1';
   assert.throws(()=>verifyPromotionNativeEconomics(row,{...f.tx,meta},f.keys,{authority:f.pins.authority}));
  }
 }
});

test('paid positive SOL native economics retains exact claimed credit and rejects authority treasury aliasing',async t=>{
 const f=await fixture(t,'distinct','20000000');verifyPromotionNativeEconomics(f.row,f.tx,f.keys,{authority:f.pins.authority});
 const changed=structuredClone(f.row);changed.request.registration.launchServiceFee.amountLamports='1';assert.throws(()=>verifyPromotionNativeEconomics(changed,f.tx,f.keys,{authority:f.pins.authority}));
 const alias=await fixture(t,'authority','20000000');assert.throws(()=>verifyPromotionNativeEconomics(alias.row,alias.tx,alias.keys,{authority:alias.pins.authority}));
});

test('paid zero SOL message retains the exact final memo and positive RICH burn without a financial transfer',async t=>{
 assert.equal(typeof api.verifyPromotionZeroServiceMessage,'function');const f=await fixture(t);api.verifyPromotionZeroServiceMessage(f.request);
 const message=decodeCustodyWire(f.request.transactionBase64).transaction.message,base=TransactionMessage.decompile(message,{addressLookupTableAccounts:[f.state.table]}).instructions;
 for(const fault of ['missing-memo','wrong-memo','memo-keys','extra-transfer','zero-burn','payer-alias']){
  const request=structuredClone(f.request),instructions=base.map(ix=>new TransactionInstruction({programId:ix.programId,keys:ix.keys.map(k=>({...k})),data:Buffer.from(ix.data)}));
  if(fault==='missing-memo')instructions.pop();if(fault==='wrong-memo')instructions.at(-1).data[0]^=1;
  if(fault==='memo-keys')instructions.at(-1).keys.push({pubkey:f.payer.publicKey,isSigner:true,isWritable:false});
  if(fault==='extra-transfer')instructions.splice(instructions.length-1,0,SystemProgram.transfer({fromPubkey:f.payer.publicKey,toPubkey:new PublicKey(f.options.quote.recipient),lamports:0}));
  if(fault==='zero-burn')instructions[0].data.writeBigUInt64LE(0n,1);if(fault==='payer-alias')request.registration.launchServiceFee.recipient=String(f.payer.publicKey);
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:f.payer.publicKey,recentBlockhash:message.recentBlockhash,instructions}).compileToV0Message([f.state.table]));request.transactionBase64=Buffer.from(tx.serialize()).toString('base64');
  assert.throws(()=>api.verifyPromotionZeroServiceMessage(request));
 }
});

test('paid economics refuses copied owners and caller RPC or verifier callbacks before dependency access',async()=>{
 assert.equal(typeof api.reviewPromotionLaunchEconomics,'function');let touched=0;
 const input={custodyResident:{},request:{},walletTransactionBase64:null};
 for(const extra of [{connection:{}},{check(){touched++;}},{fee:1},{simulate(){touched++;}},{allowZero:true}])await assert.rejects(api.reviewPromotionLaunchEconomics({...input,...extra}),/exact|field/i);
 await assert.rejects(api.reviewPromotionLaunchEconomics(input),/actual|owned|custody/i);assert.equal(touched,0);
});

test('paid zero SOL economics samples only creator and authority while positive SOL retains the distinct treasury check',async t=>{
 assert.equal(typeof api.reviewPromotionLaunchEconomics,'function');
 for(const [recipient,amount]of [['distinct','0'],['authority','0'],['pump-fee-recipient','0'],['distinct','20000000']]){
  const f=await fixture(t,recipient,amount),moduleURL=new URL('../server/custody-launch-promotion-economics.mjs?logical='+crypto.randomUUID(),import.meta.url).href;
  const shim='data:text/javascript,'+encodeURIComponent(`// ${moduleURL}\nexport const state={reads:[],simulations:[]},repository={},owner={},store={};
  const authority=${JSON.stringify(f.pins.authority)},creator=${JSON.stringify(String(f.payer.publicKey))},treasury=${JSON.stringify(f.options.quote.recipient)},amount=${JSON.stringify(amount)},cost=${JSON.stringify(f.row.economics)};
  export const connection={async getFeeForMessage(){return{context:{slot:1000},value:10000};},async getMultipleAccountsInfoAndContext(addresses){state.reads.push(addresses.map(String));return{context:{slot:1000},value:addresses.map(address=>({lamports:String(address)===creator?10000000000:2000000}))};},async simulateTransaction(_tx,options){state.simulations.push(options.accounts.addresses);return{context:{slot:1000},value:{err:null,accounts:options.accounts.addresses.map(address=>({lamports:address===creator?10000000000-Number(cost.creatorDebitLamports):address===authority?2000000:2000000+Number(amount)}))}};}};
  export const generation={assertStoreBindings(){}},actual={store,generation,rewardStore:{},policy:{generation:{baseline:{slot:1},deployment:{authority}}}},context={connection,store};
  export function requireDevnetGenerationCustodyResident(value){if(value!==owner)throw Error('Actual logical owner required');return actual;}
  export function requireDevnetGenerationAdmission(value){if(value!==generation)throw Error('Actual logical generation required');return{context};}
  export function requireOwnedCustodyPreparationRepository(value){if(value!==store)throw Error('Actual logical store required');return repository;}`);
  const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===moduleURL&&['./devnet-generation-custody.mjs','./devnet-generation-admission.mjs','./postgres-store.mjs'].includes(specifier))return{url:shim,shortCircuit:true};return next(specifier,context);}});
  let module,control;try{module=await import(moduleURL);control=await import(shim);}finally{hook.deregister();}
  assert.deepEqual(await module.reviewPromotionLaunchEconomics({custodyResident:control.owner,request:f.request,walletTransactionBase64:null}),f.row.economics);
  const expected=amount==='0'?[String(f.payer.publicKey),f.pins.authority]:[String(f.payer.publicKey),f.options.quote.recipient,f.pins.authority];
  assert.deepEqual(control.state.reads,[expected]);assert.deepEqual(control.state.simulations,[expected]);
 }
});
