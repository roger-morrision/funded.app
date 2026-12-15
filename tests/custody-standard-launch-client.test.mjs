import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {submitCustodyStandardLaunch,resumeCustodyStandardLaunch} from '../src/features/launch/custody-standard.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {recordLaunchEvent,readLaunchJournal,pendingLaunchReceipts} from '../launch-journal.js';

function fixture(){
 const payer=Keypair.generate(),recipient=Keypair.generate().publicKey,values=new Map(),calls=[];
 const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const config={ready:true,standardLaunch:true,cluster:'devnet',programId:String(recipient),initialAuthority:String(recipient),
  generationAdmission:{version:1,cluster:'devnet',generationId:'qa',generationIdentityDigest:'a'.repeat(64),baselineSlot:1},
  serviceFees:{hash:'b'.repeat(64),recipient:String(recipient)}};
 const quote={id:'launch_service_1_1234567890123456',payer:String(payer.publicKey),cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,
  policyHash:config.serviceFees.hash,amountLamports:'1',recipient:String(recipient),createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString()};
 const f={payer,storage,values,calls,config,quote,current:true,finish:0,status:'finalized',prompts:0,archives:[]};
 const session={address:String(payer.publicKey),provider:{publicKey:payer.publicKey,async signTransaction(tx){
  f.prompts++;f.onPrompt?.(tx);if(f.reject)throw Error('Rejected wallet request');tx.sign([payer]);f.afterSign?.();return tx;},
  async signMessage(bytes){return {signature:nacl.sign.detached(bytes,payer.secretKey)};}}};
 const app={connection:{},walletSignIn:{async ensure(){f.signIns=(f.signIns||0)+1;}},assertWalletSessionCurrent(){assert(f.current,'Wallet changed');},
  prepareLaunchMetadata:async options=>{options.onBeforeMetadataPost?.();return {uri:'https://funded.vip/m/qa',preparationId:'12345678-1234-1234-1234-123456789012'};},recordLaunchEvent(_id,event){f.lastEvent=event;f.onJournal?.(_id,event);},setLaunchStatus(){},
  async apiRequest(path,{body}={}){
   const action=path.split('/').at(-1);calls.push(action);
   const row=JSON.parse(storage.getItem('funded.custody-standard.'+f.mint)||'null');
   if(action==='inspect'){
    const common={mint:f.mint,creator:session.address,metadataPreparationId:'12345678-1234-1234-1234-123456789012',originalOnly:true,financialAdmission:false};
    if(f.metadataUnavailable)return {available:true,data:{mint:f.mint,status:'metadata-unavailable',originalOnly:true,financialAdmission:false}};
    return {available:true,data:f.captureExists?{...common,preparationId:'c'.repeat(64),messageHash:f.messageHash,signature:f.signature||null,status:'prepared',
     transactionBase64:f.prepareBody.transactionBase64,registration:f.prepareBody.registration,lastValidBlockHeight:99,serviceQuoteId:quote.id,...f.inspectPatch}
     :{...common,status:'unprepared'}};
   }
   if(action==='cancel-unprepared'){
    assert(!f.captureExists);return {available:true,data:{mint:f.mint,creator:session.address,metadataPreparationId:'12345678-1234-1234-1234-123456789012',status:'cancelled-unprepared',originalOnly:true,financialAdmission:false}};
   }
   if(action==='quote')return {available:true,data:{...quote,mint:body.mint}};
   if(action==='prepare'){
    const tx=VersionedTransaction.deserialize(Buffer.from(body.transactionBase64,'base64'));
    if(f.prepareBody)assert.deepEqual(body,f.prepareBody);else f.prepareBody=structuredClone(body);
    f.messageHash=createHash('sha256').update(tx.message.serialize()).digest('hex');f.afterPrepare?.();
    f.captureExists=f.commitPrepare!==false;if(f.prepareError)throw Error('Prepare acknowledgement lost');
    return {available:true,data:{schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:'c'.repeat(64),messageHash:f.messageHash,
     originalOnly:true,financialAdmission:false,platformEconomicsApproved:false,status:'prepared',walletSigners:[session.address,f.mint],unsignedTransactionBase64:body.transactionBase64,
     economics:{creatorDebitLamports:'10001',networkFeeLamports:'10000',treasuryCreditLamports:'1'}}};
   }
   assert.equal(row.preparationId,'c'.repeat(64));assert.equal(row.messageHash,f.messageHash);
   assert(!JSON.stringify(row).includes('secretKey'));
   if(row.status!=='archiving')assert(!JSON.stringify(row).includes('TransactionBase64'));
   if(action==='archive'){
    f.archives.push(body.walletTransactionBase64);
    const tx=VersionedTransaction.deserialize(Buffer.from(body.walletTransactionBase64,'base64'));
    assert(tx.signatures.every((sig,i)=>nacl.sign.detached.verify(tx.message.serialize(),sig,tx.message.staticAccountKeys[i].toBytes())));
    if(f.archiveError)throw Error('Archive unavailable before commit');
    f.signature=bs58.encode(tx.signatures[0]);
    return {available:true,data:{schemaVersion:1,kind:'protected-v3-launch-wallet',preparationId:body.preparationId,messageHash:f.messageHash,
     originalOnly:true,financialAdmission:false,platformEconomicsApproved:false,status:f.archiveStatus||'wallet-archived',walletSigners:[session.address,f.mint]}};
   }
   if(action==='setup')return {available:true,data:{mint:f.mint,setupId:'d'.repeat(64),stage:'native-created-setup-pending'}};
   if(action==='submit'&&f.submitError)throw Error('Lost acknowledgement');
   const status=action==='recover'&&!f.calls.includes('submit')?(f.signature?'wallet-archived':'prepared'):f.status;
   return {available:true,data:{mint:f.mint,preparationId:body.preparationId,messageHash:f.messageHash,signature:f.signature||null,status,originalOnly:true,financialAdmission:false,...f.overrideReceipt}};
  }};
 const build=async({mint})=>{
  f.mint=String(mint.publicKey);
  const transaction=new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:String(Keypair.generate().publicKey),instructions:[SystemProgram.createAccount({fromPubkey:payer.publicKey,newAccountPubkey:mint.publicKey,lamports:1,space:0,programId:SystemProgram.programId})]}).compileToV0Message());
  return {transaction,lastValidBlockHeight:99,buyLamports:'100',maximumBuyLamports:'101',reserveTokens:'30000000',reserveVault:String(recipient),registration:{chain:'solana',cluster:'devnet',mint:f.mint,creatorWallet:session.address,communityAllocation:3,
   feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:80,holderAirdropPercent:0,solClaimPercent:0},recipients:{xAccount:''}}},
   pumpFeeRoute:{router:String(recipient),scope:'per-mint-v3',programId:String(recipient),initialAuthority:String(recipient),protocolSplit:{operationsPercent:20,referralLevelPercents:[10,5,5],communityPercent:20,buybackPercent:40}},
   launchServiceFee:{quoteId:quote.id,policyHash:quote.policyHash,amountLamports:quote.amountLamports,recipient:quote.recipient}}};
 };
 const finishRegistration=async(_app,{policy})=>{assert.equal(policy.signature,f.signature);assert(policy.policySignature);assert.equal(policy.rewardVaultSetup.generationId,'qa');f.finish++;return {available:true,data:{...policy,onchainVerified:true}};};
 const opts={session,config,journalId:'qa',storage,build,finishRegistration,pollAttempts:1,pollDelayMs:0,
  input:{name:'QA',symbol:'QA',supply:1000000000,decimals:6,communityAllocation:3,feeShares:{solClaimPercent:0}},
  reviewedCost:{budget:'10001',networkFee:'10000',serviceFeeLamports:'1',buyMaximum:'0',quotedAt:Date.now(),expiresAt:Date.now()+60000},estimate:{...quote,estimateOnly:true,id:null}};
 f.opts=opts;f.key=()=>'funded.custody-standard.'+f.mint;f.row=()=>JSON.parse(storage.getItem(f.key()));
 f.run=()=>submitCustodyStandardLaunch(app,opts);
 f.resume=()=>resumeCustodyStandardLaunch(app,{...opts,mint:f.mint});return f;
}
test('private Standard browser launch archives both exact wallet signatures before one private send and setup',async()=>{
 const f=fixture();await f.run();assert.deepEqual(f.calls,['quote','prepare','archive','submit','setup']);assert.equal(f.finish,1);assert.equal(f.values.size,1);
});
test('private Standard browser archives a valid late wallet reply before refusing a changed session',async()=>{
 const f=fixture();f.afterSign=()=>{f.current=false;};await assert.rejects(f.run(),/Wallet changed/);
 assert.deepEqual(f.calls,['quote','prepare','archive']);assert.equal(f.finish,0);
});
test('private Standard browser resumes an uncertain original without preparing signing or submitting it again',async()=>{
 const f=fixture();f.submitError=true;await assert.rejects(f.run(),/acknowledgement/);f.submitError=false;f.status='uncertain';
 await assert.rejects(f.resume(),/pending|uncertain/i);assert.equal(f.calls.filter(x=>x==='submit').length,1);assert.equal(f.calls.filter(x=>x==='prepare').length,1);
 f.status='wallet-archived';await assert.rejects(f.resume(),/pending|consumed/i);assert.equal(f.calls.filter(x=>x==='submit').length,1);
 f.status='finalized';await f.resume();assert.equal(f.finish,1);
});
test('private Standard browser refuses excess native debit and unavailable durable storage before approval or transport',async()=>{
 const f=fixture();f.quote.amountLamports='2';await assert.rejects(f.run(),/fee|review/i);assert(!f.calls.includes('archive'));
 const blocked=fixture();blocked.storage.setItem=()=>{throw Error('Storage unavailable');};await assert.rejects(blocked.run(),/Storage/);assert.equal(blocked.calls.length,0);
 const budget=fixture();budget.config.serviceFees.hash='0'.repeat(64);await assert.rejects(budget.run(),/fee|review/i);assert(!budget.calls.includes('archive'));
});
test('private Standard browser archives after late local write failure and learns the exact authenticated receipt on reload',async()=>{
 const f=fixture(),write=f.storage.setItem;
 f.afterSign=()=>{f.current=false;f.storage.setItem=()=>{throw Error('Storage full');};};
 await assert.rejects(f.run(),error=>error.launchRecovery?.signature===f.signature&&/Storage full/.test(error.message));
 assert.deepEqual(f.calls,['quote','prepare','archive']);assert.equal(f.row().status,'prepared');assert(!f.row().signature);
 f.storage.setItem=write;f.current=true;f.overrideReceipt={messageHash:'e'.repeat(64)};
 await assert.rejects(f.resume(),/matched/);assert(!f.calls.includes('submit'));f.overrideReceipt=null;
 await f.resume();assert.equal(f.prompts,1);assert.equal(f.finish,1);assert.equal(f.archives.length,1);
 const raced=fixture();raced.afterSign=()=>{raced.storage.setItem(raced.key(),JSON.stringify({...raced.row(),otherTab:true}));};
 await assert.rejects(raced.run(),/saved launch changed/);assert(raced.row().otherTab);
 assert.deepEqual(raced.calls,['quote','prepare','archive']);
});
test('private Standard browser replays only its verified signed outbox after an archive failed before commit',async()=>{
 const f=fixture();f.archiveError=true;await assert.rejects(f.run(),/before commit/);
 const row=f.row();assert.equal(row.signedTransactionBase64,f.archives[0]);assert.equal(row.status,'archiving');
 const tampered=Buffer.from(row.signedTransactionBase64,'base64');tampered[66]^=1;
 f.storage.setItem(f.key(),JSON.stringify({...row,signedTransactionBase64:tampered.toString('base64')}));f.archiveError=false;
 await assert.rejects(f.resume(),/signature|original/i);assert.equal(f.archives.length,1);assert(!f.calls.includes('submit'));
 f.storage.setItem(f.key(),JSON.stringify(row));f.submitError=true;
 await assert.rejects(f.resume(),/acknowledgement/);assert.equal(f.archives.length,2);assert.equal(f.archives[0],f.archives[1]);
 assert(!f.row().signedTransactionBase64);f.status='uncertain';await assert.rejects(f.resume(),/pending/);
 assert.equal(f.prompts,1);assert.equal(f.calls.filter(x=>x==='submit').length,1);assert.equal(f.archives.length,2);
});
test('private Standard browser retains a recovery-only archive without initiating transport',async()=>{
 const f=fixture();f.archiveStatus='recovery-only';await assert.rejects(f.run(),/pending/);
 assert.equal(f.prompts,1);assert.equal(f.archives.length,1);assert(!f.calls.includes('submit'));
 await assert.rejects(f.resume(),/pending/);assert(!f.calls.includes('submit'));
});
test('private Standard browser checks review estimate and quote expiry after delayed preparation before prompting',async()=>{
 for(const stale of ['reviewedCost','estimate','quote']){
  const f=fixture(),now=Date.now,started=now();
  f.opts.reviewedCost.expiresAt=started+(stale==='reviewedCost'?1000:240000);
  f.opts.estimate.expiresAt=new Date(started+(stale==='estimate'?1000:240000)).toISOString();
  f.afterPrepare=()=>{Date.now=()=>started+(stale==='quote'?130000:2000);};
  try{await assert.rejects(f.run(),/expired|refresh/i);}finally{Date.now=now;}
  assert.equal(f.prompts,0);assert.deepEqual(f.calls,['quote','prepare']);
 }
});
test('private Standard browser retries a rejected unsigned original only with its live in-memory mint and reviewed mobile summary',async()=>{
 const f=fixture();f.reject=true;
 f.onPrompt=tx=>{
  assert.deepEqual(tx.fundedLaunchSigning,{localSignerPublicKeys:[f.mint]});
  assert.deepEqual(tx.fundedLaunchSummary,{kind:'launch',stepKind:'launch',mint:f.mint,tokenName:'QA',tokenSymbol:'QA',tokenDecimals:6,
   reserveTokens:'30000000',vault:String(f.config.initialAuthority),expectedSol:'0.000000100',maximumSol:'0.000000101'});
 };
 await assert.rejects(f.run(),/Rejected/);assert.equal(f.lastEvent.state,'unknown');assert.equal(f.row().status,'prepared');
 const provider=f.opts.session.provider;f.opts.session.provider={...provider};
 await assert.rejects(f.resume(),/original|expired|pending/);assert.equal(f.prompts,1);
 f.opts.session.provider=provider;f.reject=false;await f.resume();assert.equal(f.finish,1);assert.equal(f.prompts,2);
 assert.equal(f.calls.filter(action=>action==='quote').length,1);assert.equal(f.calls.filter(action=>action==='submit').length,1);
});
test('private Standard browser clears an unsigned attempt only on exact authenticated expiry and never auto-creates a mint',async()=>{
 const f=fixture();f.reject=true;await assert.rejects(f.run(),/Rejected/);const mint=f.mint;
 f.overrideReceipt={status:'expired-unsigned',messageHash:'0'.repeat(64)};await assert.rejects(f.resume(),/matched/);assert(f.row());
 const provider=f.opts.session.provider;f.opts.session.provider={...provider};
 f.overrideReceipt={status:'expired-unsigned'};assert.deepEqual(await f.resume(),{expiredUnsigned:true,mint});
 assert.equal(f.row(),null);assert.equal(f.lastEvent.state,'cancelled');assert.equal(f.prompts,1);assert.equal(f.archives.length,0);
 f.opts.session.provider=provider;f.overrideReceipt=null;f.reject=false;f.prepareBody=null;await f.run();assert.notEqual(f.mint,mint);
});
test('private Standard finalized receipt clears its exact broadcasting journal receipt before registration',async()=>{
 const f=fixture();f.onJournal=(id,event)=>recordLaunchEvent(id,event,f.storage);
 await f.run();const row=readLaunchJournal(f.storage).find(row=>row.id==='qa');
 assert(row.events.some(event=>event.state==='confirmed'&&event.signature===f.signature));
 assert.deepEqual(pendingLaunchReceipts(row),[]);
});
test('private Standard storage read failure releases its in-memory attempt for the same wallet and ticker',async()=>{
 const f=fixture(),read=f.storage.getItem;let fail=true;
 f.storage.getItem=key=>{if(fail){fail=false;throw Error('Storage read unavailable');}return read(key);};
 await assert.rejects(f.run(),/Storage read unavailable/);assert.equal(f.calls.length,0);
 await f.run();assert.equal(f.finish,1);
});
test('private Standard lost preparation acknowledgement inspects and approves only the exact existing mint and review',async()=>{
 const f=fixture();f.prepareError=true;await assert.rejects(f.run(),/acknowledgement lost/);
 const mint=f.mint;assert.equal(f.row().preparationId,undefined);assert.equal(f.lastEvent.state,'unknown');
 f.prepareError=false;f.inspectPatch={messageHash:'0'.repeat(64)};await assert.rejects(f.resume(),/inspected original/);
 assert.equal(f.prompts,0);assert(!f.calls.includes('submit'));f.inspectPatch=null;
 await f.resume();assert.equal(f.mint,mint);assert.equal(f.prompts,1);assert.equal(f.finish,1);
 assert.equal(f.calls.filter(x=>x==='quote').length,1);assert.equal(f.calls.filter(x=>x==='submit').length,1);
});
test('private Standard absent preparation cancels explicitly while unavailable metadata preserves the original draft',async()=>{
 const f=fixture();f.commitPrepare=false;f.prepareError=true;await assert.rejects(f.run(),/acknowledgement lost/);
 const mint=f.mint;f.metadataUnavailable=true;await assert.rejects(f.resume(),/metadata is not available/);
 assert(f.row());assert(!f.calls.includes('cancel-unprepared'));f.metadataUnavailable=false;
 assert.deepEqual(await f.resume(),{cancelledUnprepared:true,mint});assert.equal(f.row(),null);assert.equal(f.prompts,0);assert.equal(f.lastEvent.state,'cancelled');
 f.commitPrepare=true;f.prepareError=false;f.prepareBody=null;await f.run();assert.notEqual(f.mint,mint);
});
test('private Standard reload before metadata dispatch cancels only its definitely local draft without signing in',async()=>{
 const f=fixture();f.mint=String(Keypair.generate().publicKey);
 const row={version:1,mint:f.mint,creatorWallet:f.opts.session.address,name:'QA',symbol:'QA',journalId:'qa',generationAdmission:f.config.generationAdmission,status:'preparing',metadataRequested:false};
 f.storage.setItem(f.key(),JSON.stringify(row));
 assert.deepEqual(await f.resume(),{cancelledUnprepared:true,mint:f.mint,localOnly:true});
 assert.equal(f.signIns||0,0);assert.deepEqual(f.calls,[]);assert.equal(f.lastEvent.state,'cancelled');
 f.storage.setItem(f.key(),JSON.stringify({...row,metadataRequested:true}));f.metadataUnavailable=true;
 await assert.rejects(f.resume(),/metadata is not available/);assert(f.row());assert.equal(f.signIns,1);assert.deepEqual(f.calls,['inspect']);
});

test('private Standard developer buy requires an exact reviewed lock and retains rejected and uncertain originals',async()=>{
 const {CONFIGURED_DEVNET_PROGRAM:program}=await import('../configured-devnet-program.js');
 const selected=()=>{
  const f=fixture(),{input,config,reviewedCost}=f.opts;
  Object.assign(input,{initialBuySol:0.1,developerLockSeconds:300});
  Object.assign(config,{programId:program.programId,programDataSha256:program.programDataSha256,reserve:{developerTokenLock:{
   ready:true,cluster:'devnet',programId:program.programId,programDataSha256:program.programDataSha256,lockPeriodsSeconds:[...program.developerLockPeriodsSeconds]}}});
  Object.assign(reviewedCost,{developerBaseUnits:'1000000',developerLockSeconds:300,developerBuySol:0.1});
  const build=f.opts.build;
  f.opts.build=async args=>{const built=await build(args);built.registration.developerLockSeconds=300;built.developerBaseUnits='1000000';return built;};
  return f;
 };
 for(const change of [f=>delete f.config.reserve.developerTokenLock,f=>f.opts.input.developerLockSeconds=86400,
  f=>f.opts.reviewedCost.developerBaseUnits='0',f=>f.config.reserve.developerTokenLock.programDataSha256='0'.repeat(64)]){
  const f=selected();change(f);await assert.rejects(f.run(),/developer|escrow/i);assert.equal(f.prompts,0);assert.deepEqual(f.calls,[]);
 }
 const f=selected();f.reject=true;await assert.rejects(f.run(),/Rejected wallet request/);
 assert.equal(f.row().registration.developerLockSeconds,300);assert.deepEqual(f.calls,['quote','prepare']);
 f.reject=false;f.submitError=true;await assert.rejects(f.resume(),/acknowledgement/);
 const original=f.row();f.submitError=false;f.status='uncertain';await assert.rejects(f.resume(),/pending|uncertain/i);
 assert.equal(f.row().messageHash,original.messageHash);assert.equal(f.row().signature,original.signature);
 f.status='finalized';await f.resume();assert.equal(f.finish,1);assert.equal(f.prompts,2);
 assert.equal(f.calls.filter(v=>v==='prepare').length,2); // Same bytes rechecked only after explicit unsigned retry.
 for(const action of ['archive','submit'])assert.equal(f.calls.filter(v=>v===action).length,1);
});
