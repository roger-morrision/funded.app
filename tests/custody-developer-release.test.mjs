import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotCustodySourceRequest} from '../server/devnet-generation-custody-source.mjs';
import {custodyNativeDeveloperFixture} from './helpers/custody-native-developer-fixture.mjs';

test('private developer source admits only exact release phase with one protected mint and no caller beneficiary',()=>{
 const {request}=custodyNativeDeveloperFixture();
 const input={operation:'custody-sign',family:request.family,intentId:request.intentId,intentHash:request.intentHash,phase:request.phase,
  source:{kind:'protected-v3-launch',mint:request.sources[0].mint},messageHash:'b'.repeat(64),quoteHash:'c'.repeat(64),
  reservationId:'d'.repeat(64),signerPublicKey:request.authority};
 assert.deepEqual(snapshotCustodySourceRequest(input),input);
 for(const patch of [{family:'reward'},{phase:'vault'},{phase:'funding'},{source:{...input.source,kind:'protected-v3-launch-setup'}},
  {source:{...input.source,creator:request.authority}},{signerPublicKey:undefined},{wireHash:'a'.repeat(64)}])
  assert.throws(()=>snapshotCustodySourceRequest({...input,...patch}));
 const {signerPublicKey,...send}=input;send.operation='custody-send';send.wireHash='a'.repeat(64);
 assert.deepEqual(snapshotCustodySourceRequest(send),send);
});

test('Standard creator reconstructs one nonce-bound escrow and conserves developer and reserve units separately',async()=>{
 const {standardDeveloperConfig,standardDeveloperPurchase}=await import('../server/custody-standard-developer.mjs');
 const {CONFIGURED_DEVNET_PROGRAM:deployment}=await import('../configured-devnet-program.js');
 const {developerLockLaunchInstructions}=await import('../developer-token-lock.js');
 const {PublicKey}=await import('@solana/web3.js');
 const {request}=custodyNativeDeveloperFixture(),mint=new PublicKey(request.sources[0].mint),creator=new PublicKey(request.receivingWallets[0]);
 const env={FUNDED_DEVELOPER_LOCK_PROGRAM_ID:deployment.programId,FUNDED_DEVELOPER_LOCK_PROGRAM_DATA_SHA256:deployment.programDataSha256,FUNDED_DEVELOPER_AUTO_RELEASE_ENABLED:'true'};
 const config=standardDeveloperConfig(deployment,env);
 assert.equal(standardDeveloperConfig(deployment,{}),null);assert.equal(standardDeveloperConfig({...deployment,programDataSha256:'0'.repeat(64)},env),null);
 const amount=123456789n,quoteId='launch_service_1_0123456789abcdef',lockSeconds=300;
 const escrow=developerLockLaunchInstructions({mint,creator,amount,config,quoteId,lockSeconds});
 const args={mint,creator,config,quoteId,lockSeconds,reserveBaseUnits:30000000000000n,global:{initialRealTokenReserves:793100000000000n,tokenTotalSupply:1000000000000000n},instructions:escrow};
 const purchase=standardDeveloperPurchase(args);
 assert.equal(purchase.developerBaseUnits,amount);assert.equal(purchase.totalBaseUnits,args.reserveBaseUnits+amount);
 assert.deepEqual(purchase.escrow,escrow);
 for(const bad of [{lockSeconds:43200},{quoteId:'launch_service_1_0123456789abcdee'},{creator:mint},{instructions:[]},{instructions:[...escrow,...escrow]},
   {config:null},{instructions:developerLockLaunchInstructions({mint,creator,amount:200000000000001n,config,quoteId,lockSeconds})}])
  assert.throws(()=>standardDeveloperPurchase({...args,...bad}));
});

test('developer sweep reconciles an accepted but uncertain original across restart without a second execute',async()=>{
 const {advanceDeveloperRelease}=await import('../server/custody-developer-worker.mjs');
 const {request}=custodyNativeDeveloperFixture(),mint=request.sources[0].mint;
 const original={schemaVersion:1,kind:'developer-release-v1',preparationId:'f'.repeat(64),phase:'release',intentId:request.intentId,
  intentHash:request.intentHash,messageHash:'b'.repeat(64),walletSigners:[],financialAdmission:false};
 let sent=0,prepares=0,landed=false;
 const api={async inspectDeveloperIdentity(){return sent?original:null;},
  async prepare(){prepares++;return original;},
  async recover({preparationId}){assert.equal(preparationId,original.preparationId);
   return sent?{...original,family:'developer',originalArchived:true,transportState:'uncertain',terminalOutcome:landed?'succeeded':null}
    :{status:'prepared',preparationId,messageHash:original.messageHash};},
  async execute({preparationId}){assert.equal(preparationId,original.preparationId);sent++;throw Error('lost acknowledgement');}};
 await assert.rejects(advanceDeveloperRelease({execution:api,mint,unlockAt:100300,connection:{getLatestBlockhashAndContext:async()=>({context:{slot:800}}),getBlockTime:async()=>100300}}),/lost acknowledgement/);
 assert.equal(await advanceDeveloperRelease({execution:{...api},mint}),'pending');
 landed=true;assert.equal(await advanceDeveloperRelease({execution:{...api},mint}),'succeeded');
 assert.equal(sent,1);assert.equal(prepares,1);
 await assert.rejects(advanceDeveloperRelease({execution:{...api,recover:async()=>({...original,family:'reward'})},mint}));
 assert.equal(sent,1);
});

test('developer sweep stops before dispatch and never treats copied owner or disabled flags as custody admission',async()=>{
 const {advanceDeveloperRelease,createPrivateDeveloperWorker}=await import('../server/custody-developer-worker.mjs');
 assert.throws(()=>createPrivateDeveloperWorker({custodyResident:{},execution:{}}));
 let stopped=false,executed=0;
 const f=custodyNativeDeveloperFixture(),mint=f.request.sources[0].mint;
 const original={kind:'developer-release-v1',preparationId:'a'.repeat(64),messageHash:'b'.repeat(64),intentHash:f.request.intentHash,
  intentId:f.request.intentId,phase:'release',walletSigners:[],financialAdmission:false};
 const execution={inspectDeveloperIdentity:async()=>original,recover:async()=>{stopped=true;return {...original,status:'prepared'};},
  execute:async()=>{executed++;}};
 assert.equal(await advanceDeveloperRelease({execution,mint,stopped:()=>stopped}),'stopped');
 assert.equal(executed,0);
});

test('finalized Standard developer receipt binds both Token-2022 vaults, creator, marker, clock and exact allocation',async()=>{
 const {CONFIGURED_DEVNET_PROGRAM:deployment}=await import('../configured-devnet-program.js');
 const {standardDeveloperConfig,finalizedStandardDeveloperLock}=await import('../server/custody-standard-developer.mjs');
 const {addStandardDeveloperEscrow}=await import('./helpers/custody-developer-event.mjs');
 const {PublicKey,TransactionMessage}=await import('@solana/web3.js');
 const {TOKEN_2022_PROGRAM_ID}=await import('@solana/spl-token');
 const {launchReserveInstructions}=await import('../launch-community-reserve.js');
 const {developerLockLaunchInstructions}=await import('../developer-token-lock.js');
 const {request}=custodyNativeDeveloperFixture(),mint=new PublicKey(request.sources[0].mint),creator=new PublicKey(request.receivingWallets[0]);
 const config=standardDeveloperConfig(deployment),authority=request.authority,program=new PublicKey(deployment.programId);
 const amount=123456789n,quoteId='launch_service_1_0123456789abcdef',lockSeconds=300;
 const escrow=developerLockLaunchInstructions({mint,creator,amount,config,quoteId,lockSeconds});
 const reserve=launchReserveInstructions({mint,payer:creator,programId:program,authority,reserveTokens:30000000,decimals:6});
 const message=new TransactionMessage({payerKey:creator,recentBlockhash:request.adapter.input.blockhash,instructions:[...reserve.instructions,...escrow]}).compileToV0Message();
 const keys=message.staticAccountKeys.map(String),accounts=new Map();
 const meta={err:null,preBalances:keys.map(()=>0),postBalances:keys.map(()=>0),logMessages:[],preTokenBalances:[],
  postTokenBalances:[{accountIndex:keys.indexOf(String(reserve.destination)),mint:String(mint),owner:String(reserve.vault),uiTokenAmount:{amount:String(reserve.amount),decimals:6}}]};
 const signature='synthetic-receipt',transaction={slot:101,blockTime:100000,transaction:{signatures:[signature],message},meta};
 addStandardDeveloperEscrow({accounts,transaction,keys,program,mint,creator,amount,reserveAmount:reserve.amount});
 const proof={mint:String(mint),signature,slot:101,feePayer:String(creator),tokenProgram:String(TOKEN_2022_PROGRAM_ID),createdTimestamp:100000};
 const terms={mint:String(mint),developerLockSeconds:300,creatorWallet:String(creator),transaction:signature,feeRouterProgramId:String(program),
  feeRouterInitialAuthority:authority,marketingAgency:{},communityAllocation:3,launchServiceFee:{quoteId}};
 const connection={getAccountInfoAndContext:async address=>({context:{slot:101},value:accounts.get(String(address))})};
 const check=()=>finalizedStandardDeveloperLock({connection,proof,terms,transaction,config});
 const lock=await check();assert.equal(lock.amount,String(amount));assert.equal(lock.unlockAt,100300);assert.equal(lock.creator,String(creator));
 const mutate=async (obj,key,value)=>{const old=obj[key];obj[key]=value;await assert.rejects(check());obj[key]=old;};
 await mutate(terms,'developerLockSeconds',43200);await mutate(terms,'creatorWallet',authority);
 await mutate(terms.launchServiceFee,'quoteId','launch_service_1_abcdef0123456789');
 await mutate(meta.postTokenBalances[0].uiTokenAmount,'amount',String(reserve.amount+1n));
 await mutate(meta.postTokenBalances[1],'programId',authority);await mutate(meta.postTokenBalances[1].uiTokenAmount,'decimals',9);
 await mutate(meta.postTokenBalances[1].uiTokenAmount,'amount',String(amount-1n));
 await mutate(proof,'createdTimestamp',99999);
 assert(!Object.hasOwn(lock,'releasedAt'));
 accounts.get(lock.lock).data.writeBigInt64LE(100299n,96);
 await assert.rejects(check(),/timing/i);
 accounts.get(lock.lock).data.writeBigInt64LE(100300n,96);
 assert.deepEqual(await check(),lock);
 await mutate(meta.postTokenBalances[1].uiTokenAmount,'amount',String(amount-1n));
 await mutate(terms,'developerLockSeconds',43200);
});

test('developer terminal refuses a rewritten native start and duration even if unlock time and amount still match',async()=>{
 const {verifyCustodyDeveloperQuote,verifyCustodyDeveloperTerminal}=await import('../server/custody-native-developer-adapter.mjs');
 const {decodeCustodyWire}=await import('../server/custody-native-costs.mjs');
 const f=custodyNativeDeveloperFixture(),context={connection:f.connection,generation:null};
 const native=await verifyCustodyDeveloperQuote({context,request:f.request,wire:decodeCustodyWire(f.request.transactionBase64)});
 const original=f.land(),descriptor={request:f.request,original,quote:{nativeSource:native.source,quote:native.quote}};
 const read=()=>verifyCustodyDeveloperTerminal({context,descriptor});
 assert.equal((await read()).outcome,'succeeded');
 f.rows.delete(f.source);assert.equal((await read()).outcome,'succeeded');
 f.rows.get(native.source.developerBefore.lock.lock).data.writeBigInt64LE(78700n,80);
 await assert.rejects(read(),/original|duration|clock/i);
});

test('developer worker waits for finalized time before a new preview and still reconciles an existing original',async()=>{
 const {advanceDeveloperRelease}=await import('../server/custody-developer-worker.mjs');
 const {request}=custodyNativeDeveloperFixture(),mint=request.sources[0].mint;
 let prepares=0,reads=0;
 const execution={inspectDeveloperIdentity:async()=>null,prepare:async()=>{prepares++;throw Error('No early preparation');}};
 const options={execution,mint,unlockAt:100300,connection:{
  getLatestBlockhashAndContext:async()=>({context:{slot:800}}),getBlockTime:async slot=>{assert.equal(slot,800);reads++;return 100299;}}};
 assert.equal(await advanceDeveloperRelease(options),'locked');assert.equal(prepares,0);assert.equal(reads,1);
 const original={kind:'developer-release-v1',phase:'release',walletSigners:[],preparationId:'a'.repeat(64),messageHash:'b'.repeat(64),
  intentId:request.intentId,intentHash:request.intentHash,status:'recovery-only',financialAdmission:false};
 execution.inspectDeveloperIdentity=async()=>original;
 execution.inspectPreparation=async()=>assert.fail('A fresh quote must not precede original recovery.');
 execution.recover=async()=>({...original,family:'developer',transportState:'uncertain'});
 assert.equal(await advanceDeveloperRelease(options),'pending');assert.equal(prepares,0);assert.equal(reads,1);
});
