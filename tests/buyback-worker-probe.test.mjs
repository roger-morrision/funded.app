import{loadQaSourceProbeOwner,qaSourceProbeRequest}from'../scripts/devnet-e2e/qa-source-owner-v4.mjs';
import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {PROGRAM_ID,PROGRAM_DATA_SHA256} from '../scripts/devnet-e2e/config.mjs';
import {v3BuybackId} from '../server/v3-buyback-instruction.mjs';
import {messageTemplateHash,requireBuybackProbe,requireBuybackWire,guardBuybackJournal,guardBuybackBroadcast,eligibleQaBuybackSources,actualBuybackCrashEstablished,buybackAttemptIdentity} from '../scripts/devnet-e2e/buyback-worker-acceptance.mjs';
import {recoveryBuybackEnvironment,observeBuybackProbeChild} from '../scripts/devnet-e2e/buyback-worker-probe.mjs';
import {checkBuybackUnsigned} from '../scripts/devnet-e2e/buyback-worker-runtime.mjs';
import {verifyBuybackLifetime} from '../server/buyback-signing-lifetime.mjs';
import {execFile,fork} from 'node:child_process';import {promisify} from 'node:util';import {fileURLToPath} from 'node:url';
import {readFile,mkdtemp,mkdir,writeFile,rm,open} from 'node:fs/promises';import {once} from 'node:events';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {buybackHash} from '../scripts/devnet-e2e/buyback-worker-acceptance.mjs';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),source=bs58.encode(Buffer.alloc(64,7));
function fixture(){
 const authority=key(1),price=key(2),mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',signatureKey=source;
 const tx=new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:String(key(4).publicKey),instructions:[new TransactionInstruction({programId:new PublicKey(PROGRAM_ID),
  keys:[{pubkey:price.publicKey,isSigner:true,isWritable:false},{pubkey:key(5).publicKey,isSigner:false,isWritable:true}],data:Buffer.from('offline-boundary-fixture')})]}).compileToV0Message());
 const unsignedTransactionBase64=Buffer.from(tx.serialize()).toString('base64');tx.sign([authority,price]);
 const spec={version:1,cluster:'devnet',programId:PROGRAM_ID,programDataSha256:PROGRAM_DATA_SHA256,mint,source,settlementSignature:bs58.encode(Buffer.alloc(64,8)),authority:String(authority.publicKey),priceSigner:String(price.publicKey),
  orderKey:signatureKey,round:1,buybackId:v3BuybackId([source]).toString('hex'),venue:'curve',messageTemplateHash:messageTemplateHash(tx.message),
  qaProvenance:{mint,accepted:true,artifactSha256:'a'.repeat(64)},maximumAuthorityDebitLamports:'5000000',maximumVaultDebitLamports:'20000',minimumAuthorityLamports:'3000000000',
  quote:{maxTotalDebit:'20000',minBaseAmountOut:'10'},unsignedTransactionBase64,preparedAt:new Date().toISOString(),deadlineAt:new Date(Date.now()+240000).toISOString()};
 const row={status:'verification-pending',programId:PROGRAM_ID,approvedHash:PROGRAM_DATA_SHA256,mint,collectionSignature:source,settlementSignature:spec.settlementSignature,
  round:1,buybackId:spec.buybackId,signature:bs58.encode(tx.signatures[0]),signedTransaction:Buffer.from(tx.serialize()).toString('base64'),blockhash:tx.message.recentBlockhash,lastValidBlockHeight:100,
  priceSigner:spec.priceSigner,maxTotalDebit:'20000',minBaseAmountOut:'10'};
 let state={launches:{marker:true},v3BuybackOrders:{[signatureKey]:row}};
 const store={read:async()=>JSON.parse(JSON.stringify(state)),update:async fn=>{const draft=JSON.parse(JSON.stringify(state)),result=await fn(draft);state=draft;return result;}};
 return{tx,spec,row,store,state:()=>state};
}
test('buyback fault plans admit only explicitly proven QA Devnet source and bounded native caps',()=>{
 const f=fixture();assert.equal(requireBuybackProbe(f.spec),f.spec);
 for(const mutate of [s=>s.cluster='mainnet-beta',s=>s.qaProvenance.mint=String(key(9).publicKey),s=>s.maximumAuthorityDebitLamports='5000001',s=>s.minimumAuthorityLamports='0',s=>s.maximumVaultDebitLamports='100001',s=>s.venue='unknown',s=>s.unsignedTransactionBase64=Buffer.from(f.tx.serialize()).toString('base64')]){
  const bad=structuredClone(f.spec);mutate(bad);assert.throws(()=>requireBuybackProbe(bad));}
});
test('journal transport gate requires the actual exact durable wire before forwarding any packet',async()=>{
 const f=fixture();let sent=0;const gate=guardBuybackBroadcast({store:f.store,spec:f.spec,broadcast:async()=>{sent++;return f.row.signature;}});
 assert.equal(await gate(f.tx.serialize()),f.row.signature);assert.equal(sent,1);
 const altered=VersionedTransaction.deserialize(f.tx.serialize());altered.signatures[0][0]^=1;
 await assert.rejects(gate(altered.serialize()));assert.equal(sent,1);
 for(const mutate of [r=>r.blockhash=String(key(9).publicKey),r=>r.lastValidBlockHeight=0,r=>r.signedTransaction+='\n',r=>r.maxTotalDebit='20001']){
  const row=structuredClone(f.row);mutate(row);assert.throws(()=>requireBuybackWire(row,f.spec));}
});
test('scoped production-store guard rejects other coins and any original-attempt replacement or deletion atomically',async()=>{
 const f=fixture(),store=guardBuybackJournal(f.store,f.spec,{original:f.row});
 await store.update(s=>{s.v3BuybackOrders[f.spec.orderKey].status='finalized';});
 await assert.rejects(store.update(s=>{s.launches.marker=false;}));assert.equal(f.state().launches.marker,true);
 await assert.rejects(store.update(s=>{delete s.v3BuybackOrders[f.spec.orderKey].signedTransaction;}));
 await assert.rejects(store.update(s=>{s.v3BuybackOrders.other={status:'queued'};}));assert.equal(f.state().v3BuybackOrders.other,undefined);
});
test('spent sources and pre-existing signatures cannot be relabelled accepted-send crash evidence',()=>{
 const f=fixture(),launch={mint:f.spec.mint,cluster:'devnet',onchainVerified:true,pumpFeeRoute:{programId:PROGRAM_ID,scope:'per-mint-v3'}};
 const state={launches:{[f.spec.mint]:launch},collections:{[source]:{signature:source,mint:f.spec.mint,status:'collected',onchainVerified:true,cluster:'devnet'}},
  v3Settlements:{[source]:{status:'finalized',mint:f.spec.mint,allocationPlan:{protocol:{buybackLamports:'20000'}}}},v3BuybackOrders:{}};
 const options={state,qaMints:[f.spec.mint],programId:PROGRAM_ID};assert.equal(eligibleQaBuybackSources(options).length,1);
 state.v3BuybackOrders[source]={...f.row};assert.equal(eligibleQaBuybackSources(options).length,0);
 state.v3BuybackOrders[source]={...f.row,status:'finalized',finalized:true,vaultDebitVerified:true,burnInstructionVerified:true,spentLamports:'20000'};
 assert.equal(eligibleQaBuybackSources(options).length,0);assert.equal(eligibleQaBuybackSources({...options,qaMints:[]}).length,0);
});

test('unsigned budget guards stop changed messages, excessive fees, excess simulation debits and reserve breaches before signer access',async()=>{
 const f=fixture();let after=3099000000,fee=10000,calls=0;const connection={getBalance:async()=>3100000000,getFeeForMessage:async()=>({value:fee}),
  simulateTransaction:async()=>{calls++;return{value:{err:null,accounts:[{lamports:after}]}};}};
 assert.equal((await checkBuybackUnsigned(connection,f.spec,f.tx)).simulatedAuthorityDebitLamports,'1000000');
 after=3094000000;await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx));after=2999999999;await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx));
 after=3099000000;fee=5000001;const before=calls;await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx));assert.equal(calls,before);
 fee=10000;const changed=VersionedTransaction.deserialize(f.tx.serialize());changed.message.compiledInstructions[0].data[0]^=1;
 await assert.rejects(checkBuybackUnsigned(connection,f.spec,changed));assert.equal(calls,before);
});
test('sealed unsigned economics use the actual confirmed blockhash with context fence instead of replacing its lifetime in simulation',async()=>{
 const f=fixture(),lifetime={blockhash:f.tx.message.recentBlockhash,lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'};let feeSlot=101,simulationCalls=0;
 const connection={getBalance:async(_key,config)=>{assert.deepEqual(config,{commitment:'confirmed',minContextSlot:100});return 3100000000;},
  getFeeForMessage:async(_message,commitment)=>{assert.equal(commitment,'confirmed');return{context:{slot:feeSlot},value:10000};},
  simulateTransaction:async(_tx,config)=>{simulationCalls++;assert.equal(config.replaceRecentBlockhash,false);assert.equal(config.minContextSlot,100);return{context:{slot:101},value:{err:null,accounts:[{lamports:3099000000}]}};}};
 assert.equal((await checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime})).feeLamports,'10000');feeSlot=99;await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime}),/behind/);assert.equal(simulationCalls,1);
});

test('fresh unsigned simulation waits for its balance but proceeds while the independent fee read is pending',async()=>{
 const f=fixture(),lifetime={blockhash:f.tx.message.recentBlockhash,lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'};let resolveBalance,resolveFee,simulations=0;
 const balance=new Promise(resolve=>{resolveBalance=resolve;}),fee=new Promise(resolve=>{resolveFee=resolve;}),connection={getBalance:()=>balance,getFeeForMessage:()=>fee,simulateTransaction:async()=>{simulations++;return{context:{slot:101},value:{err:null,accounts:[{lamports:3099000000}]}};}};
 const pending=checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime});
 try{await new Promise(resolve=>setImmediate(resolve));assert.equal(simulations,0);resolveBalance(3100000000);await new Promise(resolve=>setImmediate(resolve));assert.equal(simulations,1,'Simulation must not wait for an unrelated fee response.');}
 finally{resolveBalance(3100000000);resolveFee({context:{slot:101},value:10000});}
 assert.equal((await pending).simulatedAuthorityDebitLamports,'1000000');
});

test('a failed fee read prevents a late balance response from starting an orphan unsigned simulation',async()=>{
 for(const reason of[Error('Fee RPC unavailable'),undefined,null,false,0]){const f=fixture();let resolveBalance,rejectFee,simulations=0;const balance=new Promise(resolve=>{resolveBalance=resolve;}),fee=new Promise((_resolve,reject)=>{rejectFee=reject;}),connection={getBalance:()=>balance,getFeeForMessage:()=>fee,simulateTransaction:async()=>{simulations++;return{value:{err:null,accounts:[{lamports:3099000000}]}};}};
  const pending=checkBuybackUnsigned(connection,f.spec,f.tx),refused=pending.then(()=>assert.fail('A rejected fee must refuse admission.'),error=>assert.equal(error,reason));await new Promise(resolve=>setImmediate(resolve));rejectFee(reason);await refused;resolveBalance(3100000000);await new Promise(resolve=>setImmediate(resolve));assert.equal(simulations,0);
 }
});

test('a delayed rejected balance never starts unsigned simulation while its independent fee result is still pending',async()=>{
 const f=fixture();let rejectBalance,resolveFee,simulations=0;const balance=new Promise((_resolve,reject)=>{rejectBalance=reject;}),fee=new Promise(resolve=>{resolveFee=resolve;}),connection={getBalance:()=>balance,getFeeForMessage:()=>fee,simulateTransaction:async()=>{simulations++;}};
 const pending=checkBuybackUnsigned(connection,f.spec,f.tx),refused=assert.rejects(pending,/Balance RPC unavailable/);await new Promise(resolve=>setImmediate(resolve));rejectBalance(Error('Balance RPC unavailable'));await refused;resolveFee({value:10000});await new Promise(resolve=>setImmediate(resolve));assert.equal(simulations,0);
});

test('overlapped fresh economics preserve cap and floor refusals and a delayed fee cannot pass the final signing deadline',async()=>{
 const f=fixture(),lifetime={blockhash:f.tx.message.recentBlockhash,lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'};let after=3094000000,reads=0,signs=0;
 const connection={getBalance:async()=>{reads++;return 3100000000;},getFeeForMessage:async()=>{await new Promise(resolve=>setImmediate(resolve));return{context:{slot:101},value:10000};},simulateTransaction:async()=>({context:{slot:101},value:{err:null,accounts:[{lamports:after}]}}),getBlockHeight:async()=>100,isBlockhashValid:async()=>({context:{slot:101},value:true})};
 await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime}),/cap or reserve/);after=2999999999;await assert.rejects(checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime}),/cap or reserve/);assert.equal(reads,2);
 after=3099000000;let now=Date.now();const deadlineAt=new Date(now+40000).toISOString();connection.getFeeForMessage=async()=>{await new Promise(resolve=>setImmediate(resolve));now+=11000;return{context:{slot:101},value:10000};};
 await assert.rejects((async()=>{await checkBuybackUnsigned(connection,f.spec,f.tx,{lifetime});await verifyBuybackLifetime(connection,lifetime,{minimumRemainingBlocks:40,deadlineAt,now:()=>now});signs++;})(),/deadline expired/);assert.equal(signs,0);assert.equal(reads,3);
});

test('actual QA transport uses one final deadline-aware lifetime proof after its archived original and refuses expiry during that proof',async()=>{
 const text=(await readFile(new URL('../scripts/devnet-e2e/buyback-worker-child.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n'),marker='broadcast:async(wire,row)=>{',start=text.indexOf(marker),end=text.indexOf('\n  }});',start);assert(start>=0&&end>start);
 const execute=new Function('assert','signedOriginalGate','verifyBuybackLifetime','connection','activeLifetime','spec','checkpoint','counters','actualSend','buybackAttemptIdentity','requireBuybackWire','wire','row','qaBridge','physicalOptions','let lastLifetimeObservation,accepted;return(async()=>{'+text.slice(start+marker.length,end)+'})();');
 for(const invalid of[null,'deadline','context','height']){const f=fixture(),events=[],lifetime={blockhash:f.row.blockhash,lastValidBlockHeight:100,minContextSlot:10,commitment:'confirmed'},counters={broadcastCalls:0};let proofs=0,sends=0,now=Date.now();f.spec.deadlineAt=new Date(now+40000).toISOString();
  const connection={getBlockHeight:async()=>{await new Promise(resolve=>setImmediate(resolve));if(invalid==='deadline')now+=11000;return invalid==='height'?95:50;},isBlockhashValid:async()=>({context:{slot:invalid==='context'?9:11},value:true})},verify=async(c,l,options)=>{proofs++;events.push('final-proof');assert.equal(options.minimumRemainingBlocks,10);assert.equal(options.deadlineAt,f.spec.deadlineAt);return verifyBuybackLifetime(c,l,{...options,now:()=>now});},archive={requireArchived:()=>events.push('archived-original')},send=async()=>{events.push('physical-send');sends++;return f.row.signature;};
  const run=()=>execute(assert,archive,verify,connection,lifetime,f.spec,()=>{},counters,send,buybackAttemptIdentity,requireBuybackWire,f.tx.serialize(),f.row,null,null);
  if(invalid){await assert.rejects(run());assert.equal(sends,0);}else{assert.equal(await run(),f.row.signature);assert.equal(proofs,1);assert.deepEqual(events,['archived-original','final-proof','physical-send']);assert.equal(sends,1);}
 }
});

test('recovery environment contains RPC/database context but no authority or independent price signer credentials',()=>{
 const env=recoveryBuybackEnvironment({SOLANA_CLUSTER:'devnet',SOLANA_RPC_URL_FILE:'rpc-path',DATABASE_URL_FILE:'db-path',FUNDED_V3_AUTHORITY_KEYPAIR:'private',
  FUNDED_V3_AUTHORITY_KEYPAIR_FILE:'private-path',FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_TOKEN_FILE:'price-secret',FUNDED_DEVNET_BUYBACK_PRICE_SIGNER_URL:'sign-service'});
 assert.deepEqual(env,{SOLANA_CLUSTER:'devnet',SOLANA_RPC_URL_FILE:'rpc-path',DATABASE_URL_FILE:'db-path'});
});

test('an original finalized proof alone never establishes an accepted-send child crash',()=>{
 const proof={signature:'original',wireHash:'wire',messageHash:'message'},event={type:'submitted-before-worker-confirmation',pid:42,identity:{signature:'original'},wireHash:'wire',messageHash:'message',counters:{broadcastCalls:1,confirmationCalls:0}};
 assert.equal(actualBuybackCrashEstablished({},proof),false);
 const report={acceptedSendBoundary:event,crash:{killedChild:true,killedPid:42,signal:'SIGKILL',messages:[structuredClone(event)]}};
 assert.equal(actualBuybackCrashEstablished(report,proof),true);
 for(const mutate of [r=>delete r.crash,r=>r.crash.killedPid=7,r=>r.acceptedSendBoundary.counters.confirmationCalls=1,r=>r.crash.messages=[]]){
  const bad=structuredClone(report);mutate(bad);assert.equal(actualBuybackCrashEstablished(bad,proof),false);
 }
});

test('buyback crash acceptance requires the observed SIGKILL signal, not only a requested kill',()=>{
 const proof={signature:'original',wireHash:'wire',messageHash:'message'},event={type:'submitted-before-worker-confirmation',pid:42,identity:{signature:'original'},wireHash:'wire',messageHash:'message',counters:{broadcastCalls:1,confirmationCalls:0}};
 const report={acceptedSendBoundary:event,crash:{killedChild:true,killedPid:42,signal:'SIGKILL',messages:[structuredClone(event)]}};
 assert.equal(actualBuybackCrashEstablished(report,proof),true);
 for(const signal of [undefined,null,'SIGTERM']){const bad=structuredClone(report);bad.crash.signal=signal;assert.equal(actualBuybackCrashEstablished(bad,proof),false);}
});

test('failed actual buyback child preserves observed counters and IPC in its durable report without network access',async t=>{
 const base=await mkdtemp(join(tmpdir(),'buyback-failure-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const f=fixture(),runId='0123456789abcdef',directory=join(base,'funded-buyback-worker-crash-'+runId);await mkdir(directory);
 const plan=join(directory,'plan.json'),bytes=JSON.stringify({...f.spec,runId,directory});await writeFile(plan,bytes);
 const execute=promisify(execFile),probe=fileURLToPath(new URL('../scripts/devnet-e2e/buyback-worker-probe.mjs',import.meta.url));
 await assert.rejects(execute(process.execPath,[probe,'--recover','--plan',plan,'--digest',buybackHash(bytes)],{env:{PATH:process.env.PATH,SOLANA_CLUSTER:'devnet',SOLANA_RPC_URL:'invalid-endpoint'}}));
 const report=JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
 assert.equal(report.status,'incomplete');assert.equal(report.timeout?.mode,'timeout-recovery');
 const error=report.timeout.messages.find(row=>row.type==='error');assert(error);
 assert.deepEqual(error.counters,{priceSigningRequests:0,authoritySigningCalls:0,broadcastCalls:0,freshBlockhashCalls:0,quoteCalls:0,confirmationCalls:0,injectedReadTimeouts:0});
 assert.equal(error.stage,'connection');assert(Number.isFinite(error.elapsedMs)&&error.elapsedMs>=0);
 const first=report.timeout.messages.find(row=>row.type==='stage');assert.equal(first.stage,'connection');
 assert(first.elapsedMs>=0&&Number.isFinite(first.remainingWindowMs));
 assert.equal(report.timeout.killedChild,false);assert.equal(report.timeout.exitCode,1);assert.equal(report.actualCrashAcceptance,undefined);
});

test('buyback timeout waits for in-flight accepted-boundary persistence before final report settlement',async t=>{
 const base=await mkdtemp(join(tmpdir(),'buyback-controller-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const file=join(base,'child.mjs');await writeFile(file,"process.on('message',()=>process.send({type:'submitted-before-worker-confirmation',pid:process.pid,counters:{broadcastCalls:1,confirmationCalls:0}}));process.send('ready');setInterval(()=>{},1000);");
 const processHandle=fork(file,[],{stdio:['ignore','ignore','pipe','ipc']});t.after(()=>{if(processHandle.exitCode===null&&!processHandle.killed)processHandle.kill('SIGKILL');});
 await once(processHandle,'message');
 let persisted=false;const observed=observeBuybackProbeChild(processHandle,{mode:'crash',timeout:300,onAccepted:async()=>{await new Promise(resolve=>setTimeout(resolve,450));persisted=true;}});
 processHandle.send('go');
 await assert.rejects(observed,error=>{assert.equal(persisted,true);assert.equal(error.probeChildResult.timedOut,true);assert.equal(error.probeChildResult.signal,'SIGKILL');assert.equal(error.probeChildResult.killedChild,false);assert.equal(error.probeChildResult.messages.length,1);return true;});
});

test('buyback controller observes a real SIGKILL only after its accepted boundary is durably saved',async t=>{
 const base=await mkdtemp(join(tmpdir(),'buyback-controller-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const file=join(base,'child.mjs');await writeFile(file,"process.send({type:'submitted-before-worker-confirmation',pid:process.pid,counters:{broadcastCalls:1,confirmationCalls:0}});setInterval(()=>{},1000);");
 const processHandle=fork(file,[],{stdio:['ignore','ignore','pipe','ipc']});t.after(()=>{if(processHandle.exitCode===null&&!processHandle.killed)processHandle.kill('SIGKILL');});
 const path=join(base,'accepted.json');const result=await observeBuybackProbeChild(processHandle,{mode:'crash',timeout:5000,onAccepted:async event=>{const file=await open(path,'wx');try{await file.writeFile(JSON.stringify(event));await file.sync();}finally{await file.close();}}});
 assert.equal(result.signal,'SIGKILL');assert.equal(result.killedChild,true);assert.equal(result.timedOut,false);assert.equal(result.killedPid,processHandle.pid);
 assert.deepEqual(JSON.parse(await readFile(path,'utf8')),result.messages[0]);
});
test('production candidate IPC approval is returned only after the actual unsigned proposal is durably saved',async t=>{
 const base=await mkdtemp(join(tmpdir(),'buyback-candidate-'));t.after(()=>rm(base,{recursive:true,force:true}));const file=join(base,'child.mjs'),saved=join(base,'candidate.json');
 await writeFile(file,"process.on('message',m=>{if(m.type==='approve-production-candidate'&&m.candidateDigest==='exact-digest'&&m.messageHash==='exact-message'){process.send({type:'completed',approved:true});process.disconnect();}});process.send({type:'production-unsigned-candidate',candidateDigest:'exact-digest',candidate:{messageHash:'exact-message'}});");
 const child=fork(file,[],{stdio:['ignore','ignore','pipe','ipc']});t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');});
 const result=await observeBuybackProbeChild(child,{mode:'crash',timeout:3000,onCandidate:async event=>{const f=await open(saved,'wx');try{await f.writeFile(JSON.stringify(event));await f.sync();}finally{await f.close();}return{candidateDigest:event.candidateDigest,messageHash:event.candidate.messageHash};}});
 assert.equal(result.exitCode,0);assert.equal(result.messages.at(-1).approved,true);assert.equal(JSON.parse(await readFile(saved,'utf8')).candidateDigest,'exact-digest');assert.equal(result.killedChild,false);
});
test('lifetime seal precedes signer access and full signed-original fsync precedes physical transport in actual IPC subprocess',async t=>{
 const base=await mkdtemp(join(tmpdir(),'buyback-seals-'));t.after(()=>rm(base,{recursive:true,force:true}));const file=join(base,'child.mjs'),order=[];
 await writeFile(file,"let sign=0,send=0;process.on('message',m=>{if(m.type==='ack-signing-lifetime-seal'){sign++;process.send({type:'signed-original-before-transport',digest:'wire',record:{signedTransaction:'original-wire',signature:'original-signature',sign,send}});}if(m.type==='ack-signed-original'){send++;process.send({type:'completed',sign,send});process.disconnect();}});process.send({type:'signing-lifetime-sealed',digest:'lifetime',record:{messageHash:'exact-message',sign,send}});");
 const child=fork(file,[],{stdio:['ignore','ignore','pipe','ipc']});t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');});
 const persist=async(name,message)=>{const f=await open(join(base,name),'wx');try{await f.writeFile(JSON.stringify(message.record));await f.sync();}finally{await f.close();}order.push(name);};
 const result=await observeBuybackProbeChild(child,{mode:'crash',timeout:3000,onLifetimeSeal:async m=>{assert.equal(m.record.sign,0);assert.equal(m.record.send,0);await persist('lifetime.json',m);},
  onSignedOriginal:async m=>{assert.equal(m.record.sign,1);assert.equal(m.record.send,0);assert.equal(JSON.parse(await readFile(join(base,'lifetime.json'),'utf8')).messageHash,'exact-message');await persist('original.json',m);}});
 assert.deepEqual(order,['lifetime.json','original.json']);assert.equal(result.messages.at(-1).send,1);assert.equal(JSON.parse(await readFile(join(base,'original.json'),'utf8')).signedTransaction,'original-wire');
});

test('the actual child timeout stage invokes production recovery before direct proof and refuses any replacement work',async()=>{
 const text=(await readFile(new URL('../scripts/devnet-e2e/buyback-worker-child.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const marker="\n if(values.mode==='timeout-recovery'){\n";
 const start=text.indexOf(marker);assert(start>=0,'The actual child timeout branch must remain identifiable.');
 const branch=text.slice(start+marker.length,text.indexOf('\n }else{',start));
 const execute=new Function('assert','route','proveOriginalBuyback','connection','store','spec','counters','env','original','buybackAttemptIdentity','checkpoint','qaRequest','return (async()=>{'+branch+'})();');
 const names=['priceSigningRequests','authoritySigningCalls','broadcastCalls','freshBlockhashCalls','quoteCalls'];
 for(const invalid of [null,'wire',...names]){
  const f=fixture(),original=structuredClone(f.row),counters=Object.fromEntries([...names,'injectedReadTimeouts'].map(name=>[name,0])),calls=[];
  const route=async()=>{calls.push('production-route');counters.injectedReadTimeouts++;if(invalid==='wire')await f.store.update(s=>{s.v3BuybackOrders[f.spec.orderKey].blockhash=String(key(9).publicKey);});else if(invalid)counters[invalid]++;};
  const prove=async()=>{calls.push('direct-proof');counters.injectedReadTimeouts++;throw Error('Injected archival timeout');};
  const run=()=>execute(assert,route,prove,{},f.store,f.spec,counters,{},original,buybackAttemptIdentity,()=>{},()=>qaSourceProbeRequest(null,{spec:f.spec,mode:'timeout-recovery',origin:'https://funded.vip'}));
  if(invalid)await assert.rejects(run());else{await run();assert.deepEqual(calls,['production-route','direct-proof']);assert.equal(counters.injectedReadTimeouts,2);}
 }
});

test('child journal admission preserves signing deadline and original-wire guards without repeating production chain proofs',async()=>{
 const text=(await readFile(new URL('../scripts/devnet-e2e/buyback-worker-child.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const start=text.indexOf(' const connection=await buybackProbeConnection();'),end=text.indexOf('\n const store=guardBuybackJournal',start);
 assert(start>=0&&end>start);
 const admission=new Function('assert','buybackProbeConnection','buybackProbeStore','readBuybackSource','spec','values','process','requireBuybackWire','checkpoint','loadQaSourceProbeOwner','qaSourceProbeRequest',
  'let baseStore;return (async()=>{'+text.slice(start,end)+';return original;})();');
 const f=fixture(),store={read:async()=>({v3BuybackOrders:{}})},env={FUNDED_BUYBACK_CRASH_LIVE:'devnet-reviewed-single-source'};
 const run=(mode,spec=f.spec)=>admission(assert,async()=>({}),async()=>store,async()=>{throw Error('Duplicate full readiness/settlement proof exhausted signing headroom.');},spec,{mode},{env},requireBuybackWire,()=>{},loadQaSourceProbeOwner,qaSourceProbeRequest);
 assert.equal(await run('crash'),undefined);
 await assert.rejects(run('crash',{...f.spec,deadlineAt:new Date(Date.now()+29000).toISOString()}),/insufficient signing time/);
 store.read=async()=>({v3BuybackOrders:{[f.spec.orderKey]:f.row}});
 await assert.rejects(run('crash'),/pre-existing signed burn/);
 assert.deepEqual(await run('recovery'),f.row);
 store.read=async()=>({v3BuybackOrders:{[f.spec.orderKey]:{...f.row,blockhash:String(key(9).publicKey)}}});
 await assert.rejects(run('recovery'));
});

test('command entry points refuse ambiguous modes and standalone children before any live dependency',async()=>{
 const execute=promisify(execFile),probe=fileURLToPath(new URL('../scripts/devnet-e2e/buyback-worker-probe.mjs',import.meta.url)),child=fileURLToPath(new URL('../scripts/devnet-e2e/buyback-worker-child.mjs',import.meta.url));
 for(const args of [[],['--prepare','--run']])await assert.rejects(execute(process.execPath,[probe,...args],{env:{PATH:process.env.PATH,SOLANA_CLUSTER:'devnet'}}),error=>/Choose exactly one/.test(error.stderr));
 await assert.rejects(execute(process.execPath,[child],{env:{PATH:process.env.PATH}}),error=>/parent IPC/.test(error.stderr));
});
