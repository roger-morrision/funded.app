import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {buildPairedClaimTransaction,pairedClaimDigest} from '../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../server/paired-claim-costs.mjs';
import {claimAllPaired} from '../src/features/shared/paired-claims.js';

async function fixture(kind='creator',token2022=false,referralLevel=1,present=false){
 const f=await pairedClaimFixture({kind,whole:true,token2022,level:referralLevel}),{intent:i,phase}=f;
 const before={...structuredClone(f.before),version:2};
 if(present){
  const address=i.addresses.recipientToken,account=f.accounts.get(address),bytes=Buffer.from(account.data);
  bytes.writeBigUInt64LE(0n,64);
  before.accounts[address]={owner:String(account.owner),executable:account.executable,lamports:String(account.lamports),dataBase64:bytes.toString('base64')};
 }
 const tx=buildPairedClaimTransaction({intent:i,before,phase}),cost=quotePairedClaimCosts({intent:i,before,phase});
 const {wallet,mint,generationId,level,quoteMint,tokenProgram,decimals,authority,programId}=i;
 const terms={wallet,mint,kind,level,quoteMint,tokenProgram,decimals},ids={preparationId:String(referralLevel).repeat(64),intentId:f.pins.intentHash,messageHash:pairedClaimDigest(tx.serializeMessage())};
 const common={schemaVersion:1,...ids,financialAdmission:false};
 const item={...common,...terms,intendedAmountUnits:i.amountUnits,networkFeeLamports:cost.networkFeeLamports,maximumWalletDebitLamports:cost.maximumWalletDebitLamports,
  blockhash:before.blockhash,lastValidBlockHeight:before.lastValidBlockHeight,status:'awaiting-wallet-signature',unsignedTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')};
 const row={...terms,symbol:'TEST',earnedUnits:i.amountUnits,claimedUnits:'0',claimableUnits:i.amountUnits,pendingUnits:'0'};
 const data={wallet,enabled:true,pairedFundingMode:'paired-private-v1',kinds:{creator:true,referral:true,x:false},receiptGeneration:generationId,pairedDeployment:{authority,programId},
  receiptScope:'1'.repeat(64),claims:[row],coins:{},discovery:{schemaVersion:1,scope:'2'.repeat(64),incomplete:false,nextCursor:null},receiptItems:[],receiptsIncomplete:false,nextReceiptCursor:null};
 const stored=new Map(),calls=[],messages=[];
 const state={stored,calls,messages,item,data,row,f,tx,reads:0,present};
 const session={address:wallet,provider:{async signTransaction(raw){
  calls.push('approve');assert(stored.size>0,'Original IDs must already be saved');
  if(state.reject)throw Object.assign(new Error('Rejected'),{code:4001});
  if(state.interrupted)throw new Error('Wallet dialog closed');
  raw.partialSign(f.keys.wallet);state.signature=bs58.encode(raw.signature);if(state.switch)state.changed=true;return raw;
 }}};
 const appState={EXPLORE_CLUSTER:'devnet',pairedClaimApprovalStorage:{get length(){return stored.size;},key:n=>[...stored.keys()][n],getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v),removeItem:k=>stored.delete(k)},
  showToast:m=>messages.push(m),getSolana:async()=>({Transaction}),base64ToBytes:v=>Buffer.from(v,'base64'),bytesToBase64:b=>Buffer.from(b).toString('base64'),
  assertWalletSessionCurrent:()=>{if(state.changed)throw Error('Wallet changed');},
  getTradePreviewConnection:async()=>({getBalance:async()=>state.balance??100000000,getFeeForMessage:async()=>({value:10000}),getAccountInfo:async()=>state.present?{owner:tokenProgram}:null,getMinimumBalanceForRentExemption:async space=>1000+space,
   getBlockHeight:async()=>state.expired?600:400,isBlockhashValid:async()=>({value:true})})};
 const request=async(path,opts)=>{
  if(!opts){state.reads++;return{data:state.current||data};}
  const b=opts.body;calls.push(b.action);
  assert.equal(path,'/api/tokens/'+mint+'/paired-claim/'+kind);
  if(b.action==='prepare')assert.deepEqual(b,{schemaVersion:1,action:'prepare'});
  else assert.deepEqual(b,{schemaVersion:1,action:b.action,generationId,...ids,...(b.action==='submit-wallet'?{walletTransactionBase64:b.walletTransactionBase64}:{})});
  if(b.action==='submit-wallet'){
   assert.equal(state.stored.size>=2,true);const signed=Transaction.from(Buffer.from(b.walletTransactionBase64,'base64'));
   assert.equal(signed.verifySignatures(false),true);assert.equal(bs58.encode(signed.signature),state.signature);assert.equal(signed.signatures[1].signature,null);
   state.archived=true;
  }
  if(b.action==='execute'){state.executed=true;state.present=false;if(state.archiveOnly)state.executed=false;}
  if(state.drop===b.action){state.drop=null;throw Error('Reply lost');}
  const paid={...common,...terms,originalOnly:true,status:'paid',amountUnits:i.amountUnits,signature:state.signature,...state.alterPaid};
  const result=b.action==='recover'&&state.recovery?{...common,originalOnly:true,...state.recovery}:b.action==='prepare'?item:b.action==='submit-wallet'?{...common,status:'wallet-archived'}:
    state.terminal||state.executed?paid:{...common,originalOnly:true,status:state.archived?'wallet-archived':'prepared'};
  return{data:{schemaVersion:1,mode:'paired-private-v1',generationId,wallet,mint,kind,financialAdmission:false,pairedDeployment:data.pairedDeployment,receiptScope:data.receiptScope,results:[result],...state.envelope}};
 };
 appState.apiRequest=request;Object.assign(state,{appState,session,request});
 state.run=()=>claimAllPaired({appState:{...appState},session,kind,load:()=>state.current||data,request:state.request,assertCurrent:appState.assertWalletSessionCurrent,ensureSession:async()=>true});
 return state;
}

test('paired private creator and Token-2022 referral bind whole units, quote and exact approval before submit',async()=>{
 for(const kind of ['creator','referral']){
  const f=await fixture(kind,kind==='referral'),result=await f.run();
  assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute']);assert.deepEqual(result.failures,[]);assert.equal(result.paidCoins,1);
  assert.match(f.messages[0],/TEST/);assert.match(f.messages[0],/0\.00001 SOL/);
 }
});
test('paired private lost execute reply rechecks only saved IDs on restart and validates terminal payment',async()=>{
 const f=await fixture();f.drop='execute';assert.equal((await f.run()).pending,1);
 f.alterPaid={amountUnits:'1'};assert.equal((await f.run()).paidCoins,0);f.alterPaid=null;assert.equal((await f.run()).paidCoins,1);
 assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute','recover','recover']);
});
test('paired private lost wallet archive reply is inspected before resuming the exact approval',async()=>{
 const f=await fixture();f.drop='submit-wallet';await f.run();f.expired=true;
 assert.equal((await f.run()).paidCoins,1);assert.deepEqual(f.calls,['prepare','approve','submit-wallet','recover','execute']);
});

test('paired private rejection and wallet changes do not relay or repeat an approval',async()=>{
 const r=await fixture();r.reject=true;assert.equal((await r.run()).paidCoins,0);assert.deepEqual(r.calls,['prepare','approve']);
 const f=await fixture();f.switch=true;await f.run();assert.deepEqual(f.calls,['prepare','approve']);
 f.changed=false;f.expired=true;f.current={...f.data,receiptScope:'3'.repeat(64)};await f.run();assert.deepEqual(f.calls,['prepare','approve']);
 f.current=f.data;assert.equal((await f.run()).paidCoins,1);assert.deepEqual(f.calls,['prepare','approve','recover','submit-wallet','execute']);
});
test('paired private refuses conflicting envelope, signer, payout, program, fees and generation before the wallet',async()=>{
 for(const mutate of [
  f=>f.envelope={receiptScope:'4'.repeat(64)},f=>f.envelope={pairedDeployment:{}},f=>f.envelope={generationId:'wrong'},f=>f.envelope={wallet:f.item.mint},f=>f.item.intendedAmountUnits='1',
  f=>f.item.networkFeeLamports='2',f=>f.item.maximumWalletDebitLamports='10000',f=>f.item.messageHash='f'.repeat(64),
  f=>f.data.pairedDeployment.authority=f.item.mint,f=>f.data.pairedDeployment.programId=f.item.mint,
  f=>{f.tx.instructions.at(-1).data[42]^=1;f.item.messageHash=pairedClaimDigest(f.tx.serializeMessage());f.item.unsignedTransactionBase64=f.tx.serialize({requireAllSignatures:false}).toString('base64');}
 ]){
  const f=await fixture();mutate(f);const result=await f.run();assert.equal(result.paidCoins,0);assert.deepEqual(f.calls,['prepare']);
 }
});
test('concurrent paired private clicks share one approval and one execution',async()=>{
 const f=await fixture();await Promise.all([f.run(),f.run()]);assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute']);
});

test('independent discovery and receipt pages retain both orders across twelve unrelated initial launches',async()=>{
 const {mergePairedPage}=await import('../src/features/shared/paired-claims.js');
 const f=await fixture(),{claims,coins,discovery,receiptItems,receiptsIncomplete,nextReceiptCursor,...header}=f.data;
 const initial={...f.data,claims:[],coins:{},discovery:{...discovery,incomplete:true,nextCursor:'a'.repeat(64)},receiptsIncomplete:true,nextReceiptCursor:'b'.repeat(64)};
 const {mint,quoteMint,decimals}=f.row;
 const receipt={mint,kind:'creator',level:null,quoteMint,decimals,intentId:f.item.intentId,generationId:header.receiptGeneration,state:'recoverable',intendedAmountUnits:f.item.intendedAmountUnits};
 const history={...header,receiptItems:[receipt],receiptsIncomplete:false,nextReceiptCursor:null};
 const assets={...header,claims,coins,discovery};
 const first=mergePairedPage(initial,history,'receiptAfter');
 assert.equal(first.discovery.nextCursor,initial.discovery.nextCursor);assert.equal(first.claims.length,0);
 const second=mergePairedPage(initial,assets,'discoveryAfter');
 assert.equal(second.nextReceiptCursor,initial.nextReceiptCursor);
 const complete=mergePairedPage(first,assets,'discoveryAfter');
 assert.deepEqual(complete,mergePairedPage(second,history,'receiptAfter'));
 assert.equal(complete.claims[0].recovery.intentId,receipt.intentId);
 for(const change of [{receiptScope:'f'.repeat(64)},{pairedDeployment:{...header.pairedDeployment,authority:mint}},{receiptGeneration:'other'},{wallet:mint},
  {receiptItems:[receipt,receipt]},{claims},{receiptItems:[{...receipt,generationId:'other'}]}])assert.throws(()=>mergePairedPage(initial,{...history,...change},'receiptAfter'));
 for(const change of [{receiptItems:[]},{discovery:{...discovery,scope:'f'.repeat(64)}},{claims:[f.row,f.row]}])assert.throws(()=>mergePairedPage(initial,{...assets,...change},'discoveryAfter'));
});

test('paired private reserves ATA rent even if a present account closes before inclusion',async()=>{
 for(const token2022 of [false,true]){
  const exact=await fixture('creator',token2022,1,true);
  assert.equal((await exact.run()).paidCoins,1);
  assert.equal(exact.present,false);assert.match(exact.messages[0],token2022?/0\.00001117 SOL/:/0\.000011165 SOL/);
  const under=await fixture('creator',token2022,1,true);under.item.maximumWalletDebitLamports=under.item.networkFeeLamports;
  assert.equal((await under.run()).paidCoins,0);assert.deepEqual(under.calls,['prepare']);
 }
});

test('paired private empty listing can only inspect the original shown and clears it after verified payment',async()=>{
 const {savedPairedSelections,checkSavedPairedSelection}=await import('../src/features/shared/paired-claims.js');
 const f=await fixture();f.drop='execute';await f.run();
 const options={appState:f.appState,session:f.session,data:{...f.data,claims:[]},kind:'creator'};
 const [saved]=savedPairedSelections(options);
 assert.equal(saved.item.intentId,f.item.intentId);
 assert.equal(savedPairedSelections({...options,kind:'referral'}).length,0);
 assert.equal(savedPairedSelections({...options,data:{...options.data,receiptScope:'9'.repeat(64)}}).length,0);
 f.alterPaid={signature:'bad'};await checkSavedPairedSelection(options,saved);
 assert.equal(savedPairedSelections(options).length,1);
 f.alterPaid=null;await checkSavedPairedSelection(options,saved);
 assert.equal(savedPairedSelections(options).length,0);
 await assert.rejects(()=>checkSavedPairedSelection(options,saved));
 assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute','recover','recover']);
});

test('paired W1 receipt confirmation retires only the matching local uncertainty without entering wallet approval',async()=>{
 const {checkPairedReceipts,savedPairedSelections}=await import('../src/features/shared/paired-claims.js');
 const f=await fixture();f.drop='execute';await f.run();
 const {wallet,mint,quoteMint,decimals,kind}=f.item;
 const recovery={generationId:f.data.receiptGeneration,intentId:f.item.intentId,quoteMint,decimals,amountUnits:f.item.intendedAmountUnits};
 const active={...f.data,claims:[{...f.row,recovery}]};
 f.appState.apiRequest=async(path,{body})=>{
  f.calls.push('receipt');assert.deepEqual(body,{recoveryOnly:true,generationId:recovery.generationId,intentId:recovery.intentId});
  return{data:{wallet,mint,kind,...recovery,status:'paid',originalOnly:true,financialAdmission:false}};
 };
 await checkPairedReceipts({appState:f.appState,session:f.session,data:active,kind,mint});
 assert.equal(savedPairedSelections({appState:f.appState,session:f.session,data:{...active,claims:[]},kind}).length,0);
 assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute','receipt']);
});
test('paired private refuses insufficient SOL for the full maximum before approval',async()=>{
 const f=await fixture();f.balance=Number(f.item.maximumWalletDebitLamports)-1;
 assert.equal((await f.run()).paidCoins,0);assert.deepEqual(f.calls,['prepare']);
});

test('paired private prior selectors execute only a known archived or explicitly uninvoked original',async()=>{
 for(const status of ['wallet-archived','uninvoked','recovery-only','expired','prepared','unsealed']){
  const f=await fixture();
  f.item.status=status;f.signature=bs58.encode(new Uint8Array(64).fill(1));f.terminal=status==='recovery-only';
  if(status==='unsealed')f.item.preparationId=null;
  for(const k of ['unsignedTransactionBase64','blockhash','lastValidBlockHeight','maximumWalletDebitLamports'])delete f.item[k];
  const result=await f.run();
  const verb=['wallet-archived','uninvoked'].includes(status)?'execute':['expired','recovery-only'].includes(status)?'recover':null;
  assert.deepEqual(f.calls,verb?['prepare',verb]:['prepare']);
  assert.equal(result.paidCoins,Number(verb==='execute'||f.terminal));
 }
});
test('paired private never retries an uncertain execution just because a later receipt still says archived',async()=>{
 const f=await fixture();f.drop='execute';f.archiveOnly=true;
 await f.run();assert.equal((await f.run()).pending,1);assert.equal((await f.run()).pending,1);
 assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute','recover','recover']);
});

test('paired private single claim uses the existing approval coordinator with a sign-all-only provider',async()=>{
 const f=await fixture(),sign=f.session.provider.signTransaction;
 f.session.provider={signAllTransactions:async txs=>{assert.equal(txs.length,1);return [await sign(txs[0])];}};
 const result=await f.run();
 assert.deepEqual(f.calls,['prepare','approve','submit-wallet','execute']);assert.equal(result.paidCoins,1);
});

test('paired private referral levels preserve earlier paid totals when the second original is pending',async()=>{
 const first=await fixture('referral'),second=await fixture('referral',false,2);
 first.data.claims.push(second.row);second.drop='execute';second.stored=first.stored;
 const send=first.request;
 first.request=async(path,opts)=>{
  const {body}=opts;
  if(body.action==='prepare'){
   const response=await send(path,opts);response.data.results.push(second.item);return response;
  }
  if(body.intentId===second.item.intentId){second.signature=first.signature;return second.request(path,opts);}
  return send(path,opts);
 };
 const result=await first.run();
 assert.deepEqual(result.failures,[]);assert.equal(result.paidCoins,1);assert.equal(result.pending,1);assert.equal(result.paidText.length,1);
 assert.deepEqual(first.calls,['prepare','approve','submit-wallet','execute','approve']);
 assert.deepEqual(second.calls,['submit-wallet','execute']);
 assert.equal((await first.run()).paidCoins,1);assert.deepEqual(second.calls,['submit-wallet','execute','recover']);
});

test('paired private interrupted unsigned dialog retires only after exact expired proof and waits for an explicit later claim',async()=>{
 const {savedPairedSelections,checkSavedPairedSelection}=await import('../src/features/shared/paired-claims.js');
 for(const inspect of [true,false]){
  const f=await fixture();f.interrupted=true;
  assert.match((await f.run()).failures[0].error,/dialog closed/);
  const options={appState:f.appState,session:f.session,data:{...f.data,claims:[]},kind:'creator'};
  const [saved]=savedPairedSelections(options);
  assert.equal(saved.stage,'approving');assert.equal(f.stored.size,1);
  f.recovery={status:'expired',messageHash:'3'.repeat(64)};
  assert.equal((await checkSavedPairedSelection(options,saved)).status,'verification-pending');assert.equal(f.stored.size,1);
  f.recovery={status:'expired'};
  if(inspect){
   assert.equal((await checkSavedPairedSelection(options,saved)).status,'expired');
   assert.match(f.messages.at(-1),/expired/i);
  }else{
   const result=await f.run();
   assert.equal(result.pending,0);assert.equal(result.paidCoins,0);assert.match(result.failures[0].error,/expired/i);
  }
  assert.deepEqual(f.calls,['prepare','approve','recover','recover']);assert.equal(f.stored.size,0);
  f.envelope={results:[]};await f.run();assert.equal(f.calls.at(-1),'prepare');
  assert.equal(f.calls.filter(c=>c==='approve').length,1);
 }
});
test('paired private expiry never drops a signed partial, late approval, or uncertain execution',async()=>{
 const {savedPairedSelections,checkSavedPairedSelection}=await import('../src/features/shared/paired-claims.js');
 for(const path of ['signed','late','execution']){
  const f=await fixture();
  if(path==='execution')f.drop='execute';else f.switch=true;
  await f.run();f.changed=false;f.recovery={status:'expired'};
  const options={appState:f.appState,session:f.session,data:{...f.data,claims:[]},kind:'creator'};
  const [saved]=savedPairedSelections(options),original=new Map(f.stored);
  if(path==='late'){
   const [approval,value]=[...f.stored].find(([key])=>key.includes('.approval.'));
   f.stored.delete(approval);
   f.appState.apiRequest=async(...args)=>{const result=await f.request(...args);f.stored.set(approval,value);return result;};
  }
  const n=f.calls.length;
  assert.equal((await checkSavedPairedSelection(options,saved)).status,'verification-pending');
  assert.deepEqual(f.stored,original);assert.deepEqual(f.calls.slice(n),['recover']);
 }
});

test('mixed paired referral selectors defer unsigned levels in either order and allow distinct unsealed null IDs',async()=>{
 const active=await fixture('referral',false,2),level1=await fixture('referral'),level3=await fixture('referral',false,3);
 const selector=(f,status)=>{
  const item={...f.item,status};
  if(status==='unsealed')item.preparationId=null;
  for(const key of ['unsignedTransactionBase64','maximumWalletDebitLamports','blockhash','lastValidBlockHeight'])delete item[key];
  return item;
 };
 active.signature=bs58.encode(new Uint8Array(64).fill(1));active.data.claims=[level1.row,active.row,level3.row];
 for(const input of [
  [selector(level1,'prepared'),selector(active,'wallet-archived')],
  [selector(active,'uninvoked'),selector(level1,'prepared')],
  [selector(level1,'unsealed'),selector(level3,'unsealed'),selector(active,'wallet-archived')],
  [selector(level1,'unsealed'),selector(active,'recovery-only'),selector(level3,'unsealed')]
 ]){
  active.executed=false;active.terminal=input.some(i=>i.status==='recovery-only');
  const start=active.calls.length,send=active.appState.apiRequest;
  active.request=async(path,opts)=>{
   const response=await send(path,opts);
   if(opts.body.action==='prepare')response.data.results=input;
   return response;
  };
  const result=await active.run();
  assert.deepEqual(result.failures,[]);assert.equal(result.pending,1);assert.equal(result.paidCoins,1);
  assert.deepEqual(active.calls.slice(start),['prepare',input.some(i=>i.status==='recovery-only')?'recover':'execute']);
 }
 for(const key of ['intentId','messageHash','level']){
  const first=selector(level1,'unsealed'),third=selector(level3,'unsealed');
  third[key]=first[key];
  active.envelope={results:[first,third,selector(active,'wallet-archived')]};
  active.request=active.appState.apiRequest;
  const start=active.calls.length,result=await active.run();
  assert.equal(result.failures.length,1);assert.deepEqual(active.calls.slice(start),['prepare']);
 }
});
