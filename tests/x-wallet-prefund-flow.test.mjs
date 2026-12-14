// Offline coordinator + actual shared signing engine, original wire and native
// receipt verification. Business allocation proof is an explicit trusted stub.
import test from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';import{mkdtemp,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';import{Keypair,PublicKey,Transaction}from'@solana/web3.js';import bs58 from'bs58';import nacl from'tweetnacl';
import{createStore}from'../server/store.mjs';import{createLedgerRepository}from'../server/postgres/ledger.mjs';
import{devnetPayoutContext}from'./readiness/devnet-payout-context.mjs';import{allocationAuditHash}from'../server/allocation-audit-hash.mjs';
import{xPrefundingContext,inspectXPrefundingStage,xPrefundingTarget}from'../server/x-wallet-prefund-proof.mjs';
let api;try{api=await import('../server/x-wallet-prefund.mjs');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),disc=name=>createHash('sha256').update(name).digest().subarray(0,8);
export function fixture(t,{count=1}={}){
 assert.equal(typeof api?.executeXWalletPrefunding,'function');t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network.'));
 const bank=devnetPayoutContext(),wallet=pair(38),authority=pair(33),creator=String(pair(34).publicKey),programId=String(bank.expected.programId),mint=String(bank.expected.mint),source=bs58.encode(new Uint8Array(64).fill(11)),settlementSignature=bs58.encode(new Uint8Array(64).fill(12));
 const plan={status:'allocated-not-funded',creatorDirected:{xLamports:'200000',xUserId:'123'}};
 const launch={mint,cluster:'devnet',onchainVerified:true,creatorWallet:creator,xUserId:'123',pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(authority.publicKey),protocolSplit:{}}};
 const sources=Array.from({length:count},(_,n)=>({source:bs58.encode(new Uint8Array(64).fill(11+n*2)),settlementSignature:bs58.encode(new Uint8Array(64).fill(12+n*2)),amount:'200000',allocationHash:allocationAuditHash(plan)}));
 let state={launches:{[mint]:launch},collections:Object.fromEntries(sources.map(s=>[s.source,{mint,signature:s.source,status:'collected',onchainVerified:true,cluster:'devnet',scope:'per-mint-v3',attribution:'mint-verified',programId}])),v3Settlements:Object.fromEntries(sources.map(s=>[s.source,{mint,status:'finalized',settlementSignature:s.settlementSignature,allocationPlan:structuredClone(plan),referralUpline:[]}]))};
 const store={read:async()=>structuredClone(state),update:async fn=>{const next=structuredClone(state),out=await fn(next);state=next;return out;}};
 const context=xPrefundingContext({programId,programDataSha256:bank.release.programDataSha256,authority:String(authority.publicKey),wallet:String(wallet.publicKey),mint,creator,split:{},recipients:[String(pair(35).publicKey),...Array(3).fill(String(PublicKey.default))],sources});
 const f={state:()=>state,store,context,wallet,authority,signs:0,sends:0,latest:0,lost:false,seen:[],requests:[],accounts:new Map(),receipts:new Map()};
 function targetData(phase){const c=context,i=c.intent,size={automation:233,vault:73,funding:121}[phase],d=Buffer.alloc(size);
  if(phase==='automation'){Buffer.from('668959b59cb1e7ba','hex').copy(d);[i.mint,i.creator,i.policy,...i.recipients].forEach((k,n)=>new PublicKey(k).toBuffer().copy(d,8+n*32));d[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(i.mint).toBuffer()],new PublicKey(c.programId))[1];}
  else if(phase==='vault'){disc('account:RewardVault').copy(d);new PublicKey(c.authority).toBuffer().copy(d,8);new PublicKey(i.mint).toBuffer().copy(d,40);d[72]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),new PublicKey(c.authority).toBuffer(),new PublicKey(i.mint).toBuffer()],new PublicKey(c.programId))[1];}
  else{disc('account:MintWithdrawalV3').copy(d);Buffer.from(i.fundingId,'hex').copy(d,8);new PublicKey(i.mint).toBuffer().copy(d,40);new PublicKey(i.recipient).toBuffer().copy(d,73);d.writeBigUInt64LE(BigInt(i.amountLamports),105);}return d;
 }
 const connection={...bank.connection,getGenesisHash:async()=>context.genesisHash,getSlot:async()=>600,getLatestBlockhash:async()=>{f.latest++;return{blockhash:String(pair(91).publicKey),lastValidBlockHeight:1000};},getBlockHeight:async()=>900,isBlockhashValid:async()=>({context:{slot:600},value:true}),getFeeForMessage:async()=>({context:{slot:600},value:10000}),getBalance:async()=>4000000000,getMinimumBalanceForRentExemption:async size=>size===0?1:1000,simulateTransaction:async()=>({context:{slot:600},value:{err:null}}),
  getAccountInfo:async(a,config)=>f.accounts.get(String(a))||await bank.connection.getAccountInfo(a,config),getAccountInfoAndContext:async(a,config)=>f.accounts.has(String(a))?{context:{slot:600},value:f.accounts.get(String(a))}:bank.connection.getAccountInfoAndContext(a,config),
  getSignatureStatuses:async signatures=>({context:{slot:600},value:signatures.map(s=>!f.lost&&f.receipts.has(s)?{slot:600,confirmationStatus:'finalized',err:null}:null)}),getTransaction:async s=>f.lost?null:f.receipts.get(s),
  sendRawTransaction:async bytes=>{f.sends++;state=await options.store.read();const tx=Transaction.from(bytes),stage=inspectXPrefundingStage(tx,{context}),phase=stage.phase,target=xPrefundingTarget(context,phase),row=state.v3CreatorRewardFunding[source].xWalletPreFunding.attempts[phase];assert.equal(row.transactionBase64,Buffer.from(bytes).toString('base64'));assert.equal(row.transportIntent,true);assert(tx.verifySignatures());assert.equal(String(tx.feePayer),context.wallet);f.seen.push(phase);
   const message=tx.compileMessage(),keys=message.accountKeys.map(String),pre=keys.map(k=>k===String(target)?0:4000000000),post=[...pre],add=(key,n)=>post[keys.indexOf(String(key))]+=n;add(context.wallet,-10000);add(context.authority,-1000);add(target,1000);if(phase==='funding'){add(context.intent.sourceVault,-Number(context.intent.amountLamports));add(context.intent.recipient,Number(context.intent.amountLamports));}
   const signature=bs58.encode(tx.signature);f.accounts.set(String(target),{owner:new PublicKey(programId),executable:false,lamports:1000,data:targetData(phase)});f.receipts.set(signature,{slot:600,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:null,fee:10000,preBalances:pre,postBalances:post}});if(f.lost)throw Error('Synthetic lost ACK');return signature;}};
 f.connection=connection;
 const signer={publicKey:authority.publicKey,remoteSign:async message=>{f.signs++;return nacl.sign.detached(message,authority.secretKey);}};
 const options={store,connection,authority:signer,programId,approvedHash:bank.release.programDataSha256,mint,launch,sources:sources.map(({source,amount})=>({source,amount})),wallet:String(wallet.publicKey),expiresAt:Date.now()+240000,operationsRecipient:String(pair(35).publicKey),verifyReadiness:async()=>{if(f.onReadiness)await f.onReadiness();return{ready:true,protectedPolicy:true};},loadFunding:async input=>({signature:input.signature,amount:context.intent.amountLamports,feePayer:context.wallet,feeLamports:10000,balanceDeltaVerified:true,cluster:'devnet',genesisHash:context.genesisHash,programId,mint,recipient:context.intent.recipient,category:0,withdrawal:context.intent.withdrawal}),authorize:()=>true};
 f.useStore=next=>{options.store=next;f.store=next;};f.run=async input=>{const out=await api.executeXWalletPrefunding({...options,input:input||{}});state=await options.store.read();return out;};f.approve=response=>{const tx=Transaction.from(Buffer.from(response.data.transaction,'base64'));tx.partialSign(wallet);return{walletApprovalId:response.data.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')};};return f;
}
test('three explicit wallet-paid pre-funding phases finish exact funding with immutable fee proofs, then restart signs/sends nothing new',async t=>{
 const f=fixture(t);let response=await f.run();for(const phase of['automation','vault','funding']){assert.equal(response.status,202);assert.equal(response.data.mode,'x-recipient-wallet-v1');assert.equal(response.data.phase,phase);assert.equal(response.data.feePayer,String(f.wallet.publicKey));assert.equal(response.data.accountRentPayer,String(f.authority.publicKey));response=await f.run(f.approve(response));}
 assert.equal(response.status,200);assert.equal(response.data.status,'finalized');assert.deepEqual(f.seen,['automation','vault','funding']);assert.equal(f.signs,3);assert.equal(f.sends,3);
 const row=Object.values(f.state().v3CreatorRewardFunding)[0];assert.equal(row.xWalletFeeProofs.length,3);assert.equal(row.xWalletFeeProofsHash,allocationAuditHash(row.xWalletFeeProofs));assert(row.xWalletFeeProofs.every(p=>p.feePayer===String(f.wallet.publicKey)&&String(p.feeLamports)==='10000'&&String(p.authorityAccountRentLamports)==='1000'));
 const again=await f.run();assert.equal(again.status,200);assert.equal(f.signs,3);assert.equal(f.sends,3);assert.equal(f.latest,3);
});
test('unknown signed setup remains durable and cannot fall back to app-funded setup or replace the original after restart',async t=>{
 const f=fixture(t),first=await f.run();f.lost=true;const result=await f.run(f.approve(first));assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(result.data.originalOnly,true);assert.equal(f.signs,1);assert.equal(f.sends,1);const row=Object.values(f.state().v3CreatorRewardFunding)[0],original=row.xWalletPreFunding.attempts.automation.transactionBase64;
 const again=await f.run();assert.equal(again.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(f.signs,1);assert.equal(f.sends,1);assert.equal(Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64,original);
});
test('wrong approval or changed frozen allocation reaches no authority signing or transport',async t=>{
 const f=fixture(t),first=await f.run(),input=f.approve(first);input.walletApprovalId='d'.repeat(64);const wrong=await f.run(input);assert.notEqual(wrong.status,200);assert.equal(f.signs,0);assert.equal(f.sends,0);
 await f.store.update(s=>{Object.values(s.v3Settlements)[0].allocationPlan.creatorDirected.xLamports='200001';});const changed=await f.run(f.approve(first));assert.notEqual(changed.status,200);assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('actual file-store restart retains an unknown full setup original and requires no replacement signature or send',async t=>{
 const f=fixture(t),dir=await mkdtemp(join(tmpdir(),'x-prefund-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'ledger.json'),first=createStore(file,'');await first.update(s=>Object.assign(s,f.state()));f.useStore(first);
 const request=await f.run();f.lost=true;await f.run(f.approve(request));const wire=Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64;
 f.useStore(createStore(file,''));const result=await f.run();assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(f.signs,1);assert.equal(f.sends,1);assert.equal(Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64,wire);assert(!Object.hasOwn(f.state(),'xWalletPreFundingSetupTargets'));
});

test('actual PostgreSQL entity projection and reordered JSONB preserve unknown originals in the existing financial bucket',async t=>{
 const f=fixture(t),rows=new Map(),reorder=v=>Array.isArray(v)?v.map(reorder):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).reverse().map(k=>[k,reorder(v[k])])):v;let locked=false;
 const client={release(){},async query(sql,params){if(sql.startsWith('SELECT pg_advisory_xact_lock'))locked=true;if(sql.startsWith('SELECT version, last_indexed_at'))return{rows:[{version:4}]};if(sql==='SELECT bucket, entity_key, payload FROM public.state_entities')return{rows:[...rows.values()].map(reorder)};if(sql.startsWith('INSERT INTO public.state_entities')){assert(locked);rows.set(params[0]+':'+params[1],{bucket:params[0],entity_key:params[1],payload:reorder(JSON.parse(params[2]))});}return{rows:[],rowCount:0};}},pool={connect:async()=>client},repo=()=>createLedgerRepository({pool,ensureReady:async()=>{}});
 await repo().update(s=>Object.assign(s,f.state()));f.useStore(repo());const request=await f.run();f.lost=true;await f.run(f.approve(request));const wire=Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64;
 f.useStore(repo());const result=await f.run();assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(f.signs,1);assert.equal(f.sends,1);assert.equal(Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.transactionBase64,wire);assert(![...rows.values()].some(r=>r.bucket==='xWalletPreFundingSetupTargets'));
});

test('another persisted context holding the same setup target blocks authority signing before any transport',async t=>{
 const f=fixture(t),request=await f.run(),i=f.context.intent,other=xPrefundingContext({programId:f.context.programId,programDataSha256:f.context.programDataSha256,authority:f.context.authority,wallet:f.context.wallet,mint:i.mint,creator:i.creator,initialAuthority:i.initialAuthority,split:i.split,recipients:i.recipients,sources:[{...i.sources[0],source:bs58.encode(new Uint8Array(64).fill(16)),settlementSignature:bs58.encode(new Uint8Array(64).fill(17))}]});
 await f.store.update(s=>{s.v3CreatorRewardFunding[other.intent.sources[0].source]={xWalletPreFunding:{version:1,context:other,attempts:{automation:{state:'signing',signingToken:'retained-uncertain-authority-operation'}}}};});
 const result=await f.run(f.approve(request));assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(f.signs,0);assert.equal(f.sends,0);
});

test('a combined X funding original has one fee proof set and distinct exact member amounts through restart',async t=>{
 const f=fixture(t,{count:2});let result=await f.run();for(const phase of['automation','vault','funding']){assert.equal(result.data.phase,phase);result=await f.run(f.approve(result));}assert.equal(result.status,200);assert.equal(result.data.amountLamports,'400000');
 const rows=Object.values(f.state().v3CreatorRewardFunding);assert.equal(rows.length,2);assert(rows.every(r=>r.amount==='200000'&&r.batchTotalAmount==='400000'&&r.signature===result.data.signature&&r.xWalletFeeProofs.length===3));assert.equal(rows[0].xWalletFeeProofsHash,rows[1].xWalletFeeProofsHash);
 assert.equal((await f.run()).status,200);assert.equal(f.signs,3);assert.equal(f.sends,3);
});

test('changed X owner after awaited readiness cannot reach authority cosigning or transport',async t=>{
 const f=fixture(t),request=await f.run();f.onReadiness=async()=>{await f.store.update(s=>{s.launches[f.context.intent.mint].xUserId='456';});};
 const result=await f.run(f.approve(request));assert.notEqual(result.status,200);assert.equal(f.signs,0);assert.equal(f.sends,0);assert.equal(Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts.automation.walletSignedTransaction,f.approve(request).walletSignedTransaction);
});

async function retainedWalletApproval(t,{count=1,funding=false,refreshed=false}={}){
 const f=fixture(t,{count});let request=await f.run();
 if(funding)for(const phase of ['automation','vault']){assert.equal(request.data.phase,phase);request=await f.run(f.approve(request));}
 const phase=request.data.phase,input=f.approve(request);
 if(refreshed){const tx=Transaction.from(Buffer.from(request.data.transaction,'base64'));tx.recentBlockhash=String(pair(92).publicKey);tx.partialSign(f.wallet);input.walletSignedTransaction=tx.serialize({requireAllSignatures:false}).toString('base64');}
 f.onReadiness=async()=>{throw Error('Synthetic stopped readiness after wallet approval');};
 await f.run(input);
 const attempt=()=>Object.values(f.state().v3CreatorRewardFunding)[0].xWalletPreFunding.attempts[phase];
 assert.equal(attempt().state,'wallet-approved');assert.equal(attempt().walletSignedTransaction,input.walletSignedTransaction);
 return{f,phase,attempt,input};
}

test('fresh Devnet lifetime evidence classifies an unchanged wallet-only X funding approval without signing or journal changes',async t=>{
 const {f,attempt}=await retainedWalletApproval(t,{count:3,funding:true,refreshed:true}),before=allocationAuditHash(f.state()),retained=structuredClone(attempt()),signs=f.signs,sends=f.sends,latest=f.latest;
 const approved=Transaction.from(Buffer.from(retained.walletSignedTransaction,'base64'));let checked=0;
 assert.notEqual(approved.recentBlockhash,retained.blockhash,'The wallet-refreshed hash is the approval being diagnosed');
 f.connection.getSlot=async commitment=>{assert.equal(commitment,'finalized');return 600;};
 f.connection.isBlockhashValid=async(blockhash,options)=>{checked++;assert.equal(blockhash,approved.recentBlockhash);assert.deepEqual(options,checked===1?{commitment:'finalized',minContextSlot:600}:{commitment:'confirmed',minContextSlot:601});return{context:{slot:601},value:false};};
 const result=await f.run();
 assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(result.data.blockingOriginalStatus,'wallet-approval-unusable');assert.equal(result.data.retryable,false);
 assert.equal(result.data.walletSignatureRetained,true);assert.equal(result.data.authoritySigningStarted,false);assert.equal(checked,2);
 assert.equal(allocationAuditHash(f.state()),before);assert.deepEqual(attempt(),retained);assert.equal(f.signs,signs);assert.equal(f.sends,sends);assert.equal(f.latest,latest);
});

test('unknown network finality or malformed wallet-only X approvals remain pending without unusable classification',async t=>{
 for(const mode of ['network','rpc','stale','unknown','valid','confirmed-rpc','confirmed-stale','malformed','signature','intent','authority','changed','bytes-changed','source-changed']){
  const {f,phase}=await retainedWalletApproval(t);let reads=0;
  f.connection.isBlockhashValid=async(_blockhash,{commitment})=>{reads++;if(mode==='rpc'||mode==='confirmed-rpc'&&commitment==='confirmed')throw Error('Synthetic finality unavailable');
   if(mode==='changed')await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding))row.xWalletPreFunding.attempts[phase].signingToken='concurrent-signing-marker';});
   if(mode==='bytes-changed')await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding))row.xWalletPreFunding.attempts[phase].walletSignedTransaction='concurrently-changed';});
   if(mode==='source-changed')await f.store.update(state=>{state.launches[f.context.intent.mint].xUserId='456';});
   return{context:{slot:mode==='stale'||mode==='confirmed-stale'&&commitment==='confirmed'?599:600},value:mode==='unknown'?null:mode==='valid'};};
  if(mode==='network')f.connection.getGenesisHash=async()=> 'wrong-network';
  if(mode==='malformed')await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding))row.xWalletPreFunding.attempts[phase].walletSignedTransaction='invalid';});
  if(['signature','intent','authority'].includes(mode))await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding)){const saved=row.xWalletPreFunding.attempts[phase],tx=Transaction.from(Buffer.from(saved.walletSignedTransaction,'base64'));
   if(mode==='signature')tx.signatures[0].signature=Buffer.alloc(64);if(mode==='intent'){tx.instructions[0].data[0]^=1;tx.partialSign(f.wallet);}if(mode==='authority')tx.partialSign(f.authority);
   saved.walletSignedTransaction=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');}});
  const before=['changed','bytes-changed','source-changed'].includes(mode)?null:allocationAuditHash(await f.store.read()),result=await f.run();
  assert.notEqual(result.data.blockingOriginalStatus,'wallet-approval-unusable',mode);assert.notEqual(result.status,200);assert.equal(result.data.originalOnly,true);assert.equal(result.data.retryable,true);
  if(before)assert.equal(allocationAuditHash(f.state()),before,mode);
  assert.equal(f.signs,0);assert.equal(f.sends,0);assert.equal(f.latest,1);if(['network','malformed','signature','intent','authority'].includes(mode))assert.equal(reads,0);
 }
});

test('an X authority signing marker remains original-only and never uses the wallet-only expiry diagnostic',async t=>{
 const {f,phase}=await retainedWalletApproval(t);
 await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding)){const saved=row.xWalletPreFunding.attempts[phase];saved.state='signing';saved.signingToken='retained-uncertain-authority-operation';}});
 f.connection.isBlockhashValid=async()=>assert.fail('Authority signing must retain original reconciliation');
 const before=allocationAuditHash(await f.store.read()),result=await f.run();assert.equal(result.data.code,'X_WALLET_ORIGINAL_PENDING');
 assert.notEqual(result.data.blockingOriginalStatus,'wallet-approval-unusable');assert.equal(result.data.retryable,true);assert.equal(allocationAuditHash(f.state()),before);assert.equal(f.signs+f.sends,0);
});

test('a confirmed-valid wallet-refreshed X approval is not unusable merely because its hash is not finalized',async t=>{
 const {f}=await retainedWalletApproval(t,{refreshed:true}),before=allocationAuditHash(f.state());
 f.connection.isBlockhashValid=async(_blockhash,{commitment})=>({context:{slot:commitment==='finalized'?600:601},value:commitment==='confirmed'});
 const result=await f.run();assert.notEqual(result.data.blockingOriginalStatus,'wallet-approval-unusable');assert.equal(result.data.retryable,true);
 assert.equal(allocationAuditHash(f.state()),before);assert.equal(f.signs+f.sends,0);assert.equal(f.latest,1);
});

test('a still-usable retained wallet-only X approval continues its existing signing path without replacement',async t=>{
 const {f,attempt,input}=await retainedWalletApproval(t,{refreshed:true});f.onReadiness=null;
 const result=await f.run();assert.equal(result.status,202);assert.equal(result.data.phase,'vault');assert.equal(attempt().walletSignedTransaction,input.walletSignedTransaction);
 assert.equal(attempt().state,'verified');assert.equal(f.signs,1);assert.equal(f.sends,1);assert.equal(f.latest,2);
});
