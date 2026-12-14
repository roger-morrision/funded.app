import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import {Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {AccountLayout,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {executeDeveloperRelease} from '../../server/developer-release-journal.mjs';
import {createDeveloperAutoRelease} from '../../server/developer-auto-release.mjs';
import {developerLockAddresses,developerReleaseInstructions,DEVELOPER_TOKEN_LOCK_PROGRAM_ID} from '../../developer-token-lock.js';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';

const signer=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
function memoryStore(state={}){
 return{state,async read(){return structuredClone(state);},async update(fn){return fn(state);}};
}
function journalFixture({mintSeed=123}={}){
 const authorityKey=signer(121),creator=signer(122).publicKey,mint=signer(mintSeed).publicKey;
 const f={store:memoryStore(),prepared:0,signed:0,sent:[],balance:9_000_000_000,fee:5000,rent:2_000_000,finalized:false};
 const authority={publicKey:authorityKey.publicKey,remoteSign:async bytes=>{f.signed++;return nacl.sign.detached(bytes,authorityKey.secretKey);}};
 const intent={cluster:'devnet',programId:CONFIGURED_DEVNET_PROGRAM.programId,mint:String(mint),creator:String(creator),payer:String(authority.publicKey),amount:'1234567',unlockAt:100300,approvedHash:'a'.repeat(64)};
 const connection={getGenesisHash:async()=>GENESIS,getBalance:async()=>f.balance,
  getBalanceAndContext:async()=>({context:{slot:1000},value:f.balance}),getFeeForMessage:async()=>({value:f.fee}),
  isBlockhashValid:async()=>({value:true}),getSignatureStatuses:async()=>({value:[null]}),getBlockHeight:async()=>90,
  sendRawTransaction:async raw=>{
   const row=f.store.state.developerTokenReleases[`${intent.programId}:${intent.mint}`];
   assert.equal(row.signedTransaction,Buffer.from(raw).toString('base64'),'Exact signed bytes must be durable before every broadcast.');
   f.sent.push(Buffer.from(raw));throw Error('Unknown RPC send outcome');
  }};
 const prepare=async()=>{f.prepared++;return{transaction:new VersionedTransaction(new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:String(signer(124).publicKey),
  instructions:developerReleaseInstructions({mint,creator,payer:authority.publicKey,programId:intent.programId})}).compileToV0Message()),lastValidBlockHeight:100,rentLamports:f.rent};};
 f.args={store:f.store,connection,authority,intent,prepare,prove:async row=>f.finalized?{status:'finalized',signature:row.signature,amount:intent.amount,slot:1000}:{status:'pending'},now:()=>1_000_000};
 return f;
}

test('automatic developer release preserves more than 3 SOL after fee and destination rent',async()=>{
 for(const balance of [3_000_000_000,3_002_004_999,3_002_005_000]){
  const f=journalFixture();f.balance=balance;
  await assert.rejects(executeDeveloperRelease(f.args),/payer budget unavailable/);
  assert.equal(f.signed,0);assert.equal(f.sent.length,0);
 }
 const f=journalFixture();f.balance=3_002_005_001;
 assert.equal((await executeDeveloperRelease(f.args)).status,'pending');
 assert.equal(f.signed,1);assert.equal(f.sent.length,1);
});

test('unknown automatic release outcomes reuse durable bytes and never prepare or sign a replacement',async()=>{
 const f=journalFixture();
 const first=await executeDeveloperRelease(f.args),second=await executeDeveloperRelease(f.args);
 assert.equal(first.status,'pending');assert.equal(second.signature,first.signature);
 assert.equal(f.prepared,1);assert.equal(f.signed,1);assert.equal(f.sent.length,2);assert(f.sent[0].equals(f.sent[1]));
 f.finalized=true;const completed=await executeDeveloperRelease(f.args);
 assert.equal(completed.status,'finalized');assert.equal(completed.signature,first.signature);assert.equal(f.sent.length,2);
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.status,'finalized');assert.equal(row.signedTransaction,f.sent[0].toString('base64'));
});

test('expired absent developer original stays retained and cannot authorize another preparation',async()=>{
 const f=journalFixture(),first=await executeDeveloperRelease(f.args);
 const original=structuredClone(f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`]);
 f.args.connection.getBlockHeight=async()=>101;
 for(let n=0;n<2;n++){
  const result=await executeDeveloperRelease(f.args);assert.equal(result.status,'pending');assert.equal(result.signature,first.signature);
 }
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.signedTransaction,original.signedTransaction);assert.equal(row.blockhash,original.blockhash);
 assert.equal(row.lastValidBlockHeight,100);assert.equal(f.prepared,1);assert.equal(f.signed,1);assert.equal(f.sent.length,1);
});

test('a finalized failed developer original is preserved without automatic replacement',async()=>{
 const f=journalFixture(),first=await executeDeveloperRelease(f.args);
 f.args.connection.getSignatureStatuses=async()=>({value:[{confirmationStatus:'finalized',err:{InstructionError:[0,'Custom']}}]});
 for(let n=0;n<2;n++)assert.deepEqual(await executeDeveloperRelease(f.args),{status:'failed',signature:first.signature});
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.signature,first.signature);assert.equal(row.signedTransaction,f.sent[0].toString('base64'));
 assert.equal(row.lastValidBlockHeight,100);assert.equal(f.prepared,1);assert.equal(f.signed,1);assert.equal(f.sent.length,1);
});

test('legacy developer attempts without their original cannot be silently replaced',async()=>{
 const f=journalFixture();await executeDeveloperRelease(f.args);
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`],signature=row.signature;
 row.attempts=[{signature,status:'expired',preparedAt:row.preparedAt,reservedLamports:row.reservedLamports}];
 delete row.signature;delete row.signedTransaction;row.status='expired';row.leaseUntil=0;
 const before=structuredClone(row),result=await executeDeveloperRelease(f.args);
 assert.equal(result.status,'pending');assert.deepEqual(row,before);
 assert.equal(f.prepared,1);assert.equal(f.signed,1);assert.equal(f.sent.length,1);
});

test('uncertain developer signing remains reserved after lease expiry and archives a late original',async()=>{
 const f=journalFixture();let finishSign,signStarted;
 const started=new Promise(resolve=>{signStarted=resolve;}),finished=new Promise(resolve=>{finishSign=resolve;});
 const remote=f.args.authority.remoteSign;f.args.authority.remoteSign=async bytes=>{signStarted();await finished;return remote(bytes);};
 let clock=1_000_000;f.args.now=()=>clock;
 const first=executeDeveloperRelease(f.args);await started;clock=2_000_000;
 const second=executeDeveloperRelease(f.args);await new Promise(setImmediate);const preparations=f.prepared;
 finishSign();const [result,later]=await Promise.all([first,second]);
 assert.equal(later.status,'pending');assert.equal(preparations,1);
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.signature,result.signature);assert.equal(typeof row.signedTransaction,'string');assert.equal(f.signed,1);
});

test('pending automatic release rechecks the 3 SOL reserve before rebroadcasting saved bytes',async()=>{
 const f=journalFixture(),first=await executeDeveloperRelease(f.args);
 f.balance=3_002_005_000;
 await assert.rejects(executeDeveloperRelease(f.args),/payer budget unavailable/);
 assert.equal(f.sent.length,1);assert.equal(f.signed,1);assert.equal(f.prepared,1);
 f.balance=3_002_005_001;
 const next=await executeDeveloperRelease(f.args);
 assert.equal(next.signature,first.signature);assert.equal(f.sent.length,2);assert.equal(f.signed,1);
});

test('developer daily budget is reserved durably before remote signing',async()=>{
 const f=journalFixture();f.store.state.developerTokenReleases={other:{preparedAt:1_000_000,reservedLamports:19_000_000}};
 await assert.rejects(executeDeveloperRelease(f.args),/Daily developer release budget exhausted/);
 assert.equal(f.signed,0);assert.equal(f.sent.length,0);
});

test('unresolved developer signing never ages out of the rolling daily budget or resets its reservation time',async()=>{
 const a=journalFixture(),b=journalFixture({mintSeed:125}),c=journalFixture({mintSeed:126});let clock=1_000_000,release,started;
 const ready=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const shared=a.store;for(const f of [a,b,c]){f.rent=9_995_000;f.store=shared;f.args.store=shared;f.args.now=()=>clock;}
 const remote=a.args.authority.remoteSign;a.args.authority.remoteSign=async bytes=>{started();await gate;return remote(bytes);};
 const first=executeDeveloperRelease(a.args);await ready;clock+=86_400_001;
 let refused;
 try{await executeDeveloperRelease(b.args);try{await executeDeveloperRelease(c.args);}catch(error){refused=error;}}
 finally{release();await first;}
 assert.match(refused?.message||'',/Daily developer release budget exhausted/);
 assert.equal(c.signed,0);assert.equal(c.sent.length,0);assert.equal(a.sent.length+b.sent.length,2);
 const row=a.store.state.developerTokenReleases[`${a.args.intent.programId}:${a.args.intent.mint}`];
 assert.equal(row.preparedAt,1_000_000);assert.equal(row.signedTransaction,a.sent[0].toString('base64'));
});

test('late developer bytes are archived before a changed transport budget refuses their send',async()=>{
 const f=journalFixture();let release,started;
 const ready=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const remote=f.args.authority.remoteSign;f.args.authority.remoteSign=async bytes=>{started();await gate;return remote(bytes);};
 const first=executeDeveloperRelease(f.args);await ready;
 f.store.state.developerTokenReleases.other={status:'signing',preparedAt:1_000_000,reservedLamports:20_000_000};
 release();await assert.rejects(first,/Daily developer release budget exhausted/);
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.status,'pending');assert.equal(typeof row.signedTransaction,'string');assert.equal(typeof row.signature,'string');
 assert.equal(f.signed,1);assert.equal(f.sent.length,0);
});

test('concurrent developer mints reserve the aggregate 3 SOL payer floor before another signer',async()=>{
 const a=journalFixture(),b=journalFixture({mintSeed:125}),shared=a.store;
 for(const f of [a,b]){f.rent=9_995_000;f.balance=3_010_000_001;f.store=shared;f.args.store=shared;}
 await executeDeveloperRelease(a.args);
 await assert.rejects(executeDeveloperRelease(b.args),/payer budget unavailable/);
 assert.equal(a.sent.length,1);assert.equal(b.signed,0);assert.equal(b.sent.length,0);
});

test('a late developer original remains archived when other commitments consume the protected payer floor',async()=>{
 const f=journalFixture();f.balance=3_004_010_001;let release,started;
 const ready=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const remote=f.args.authority.remoteSign;f.args.authority.remoteSign=async bytes=>{started();await gate;return remote(bytes);};
 const first=executeDeveloperRelease(f.args);await ready;
 f.store.state.developerTokenReleases.other={intent:{payer:String(f.args.authority.publicKey)},status:'signing',preparedAt:1_000_000,reservedLamports:3_000_000};
 release();await assert.rejects(first,/payer budget unavailable/);
 const row=f.store.state.developerTokenReleases[`${f.args.intent.programId}:${f.args.intent.mint}`];
 assert.equal(row.status,'pending');assert.equal(typeof row.signedTransaction,'string');assert.equal(f.signed,1);assert.equal(f.sent.length,0);
});

test('developer signing refuses missing or stale contextual payer balance without a numeric fallback',async()=>{
 for(const response of [undefined,{value:9_000_000_000},{context:{slot:0},value:9_000_000_000},{context:{slot:999},value:9_000_000_000}]){
  const f=journalFixture();f.store.state.developerTokenReleases={prior:{intent:{payer:f.args.intent.payer},status:'finalized',reservedLamports:10_000_000,
   signature:'prior',proof:{status:'finalized',signature:'prior',slot:1000},preparedAt:1_000_000}};
  f.args.connection.getBalanceAndContext=async()=>response;
  await assert.rejects(executeDeveloperRelease(f.args),/balance context unavailable/);
  assert.equal(f.signed,0);assert.equal(f.sent.length,0);
 }
});

test('developer finality advancing during a contextual balance read refuses signing until that slot is covered',async()=>{
 const f=journalFixture();let reads=0;
 const prior={intent:{payer:f.args.intent.payer},status:'pending',reservedLamports:10_000_000,signature:'prior',preparedAt:1_000_000};
 f.store.state.developerTokenReleases={prior};
 const advance=()=>{prior.status='finalized';prior.proof={status:'finalized',signature:'prior',slot:2000};prior.finalizedAt=1_000_000;};
 f.args.connection.getBalance=async()=>{advance();return 9_000_000_000;};
 f.args.connection.getBalanceAndContext=async(_payer,options)=>{
  reads++;if(reads===1){advance();return {context:{slot:1500},value:9_000_000_000};}
  assert.equal(options.minContextSlot,2000);return {context:{slot:2000},value:9_000_000_000};
 };
 await assert.rejects(executeDeveloperRelease(f.args),/balance context unavailable/);
 assert.equal(f.signed,0);assert.equal(f.sent.length,0);
 // A different mint can proceed after a contextual observation covers the same original's terminal slot.
 const next=journalFixture({mintSeed:125});next.store=f.store;next.args.store=f.store;
 next.args.connection.getBalanceAndContext=f.args.connection.getBalanceAndContext;
 assert.equal((await executeDeveloperRelease(next.args)).status,'pending');assert.equal(next.signed,1);
});

test('saved automatic release intent cannot change the original creator or allocation',async()=>{
 const f=journalFixture();await executeDeveloperRelease(f.args);
 for(const changed of [{creator:String(signer(125).publicKey)},{amount:'1234568'}])
  await assert.rejects(executeDeveloperRelease({...f.args,intent:{...f.args.intent,...changed}}),/intent changed/);
 assert.equal(f.prepared,1);assert.equal(f.signed,1);assert.equal(f.sent.length,1);
});

function workerFixture(){
 const mint=signer(126).publicKey,creator=signer(127).publicKey,authority=signer(128),programId=CONFIGURED_DEVNET_PROGRAM.programId;
 const addresses=developerLockAddresses({mint,creator,programId}),amount=1234567n,lockedAt=100000,unlockAt=100300;
 const lock=Buffer.alloc(105);Buffer.from('c9e00b0c19713f1d','hex').copy(lock);mint.toBuffer().copy(lock,8);creator.toBuffer().copy(lock,40);
 lock.writeBigUInt64LE(amount,72);lock.writeBigInt64LE(BigInt(lockedAt),80);lock.writeBigInt64LE(BigInt(unlockAt),88);lock[104]=addresses.bump;
 const vault=Buffer.alloc(AccountLayout.span);AccountLayout.encode({mint,owner:addresses.lock,amount,delegateOption:0,delegate:PublicKey.default,state:1,isNativeOption:0,isNative:0n,delegatedAmount:0n,closeAuthorityOption:0,closeAuthority:PublicKey.default},vault);
 const launch={mint:String(mint),creatorWallet:String(creator),onchainVerified:true,cluster:'devnet',developerTokenLock:{verified:true,programId,amount:String(amount)}};
 const store=memoryStore({launches:{[mint]:launch}}),f={store,launch,time:unlockAt-1,calls:[],programId,mint,creator,authority,addresses};
 const connection={getGenesisHash:async()=>GENESIS,getSlot:async()=>10,getBlockTime:async()=>f.time,getLatestBlockhash:async()=>({blockhash:String(signer(129).publicKey),lastValidBlockHeight:100}),
  getAccountInfo:async key=>key.equals(addresses.lock)?{owner:new PublicKey(programId),data:lock}:key.equals(addresses.vault)?{owner:TOKEN_2022_PROGRAM_ID,data:vault}:key.equals(addresses.source)?{}:null};
 f.worker=createDeveloperAutoRelease({store,connection,solanaCluster:'devnet',env:{FUNDED_DEVELOPER_AUTO_RELEASE_ENABLED:'true'},v3AuthorityKeypair:()=>authority,logger:{error(){}},
  configReader:async({programId:requested})=>({ready:requested===programId,programId:requested,programDataSha256:'a'.repeat(64)}),
  execute:async args=>{f.calls.push(args);const built=await args.prepare();const instructions=TransactionMessage.decompile(built.transaction.message).instructions;
   assert.equal(instructions.length,2);const release=instructions[1];
   assert(release.keys[0].pubkey.equals(authority.publicKey));assert(release.keys[0].isSigner);
   assert(release.keys[1].pubkey.equals(creator));assert.equal(release.keys[1].isSigner,false);
   assert(release.keys[5].pubkey.equals(addresses.source));
   assert.equal(args.intent.creator,String(creator));assert.equal(args.intent.amount,String(amount));
   return{status:'finalized',signature:'fixture'};
  }});
 return f;
}

test('automatic worker waits for finalized unlock and releases only to the original creator without creator approval',async()=>{
 const f=workerFixture();await f.worker.tick();assert.equal(f.calls.length,0);
 f.time=100300;const result=await f.worker.tick();assert.equal(result.released,1);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].intent.payer,String(f.authority.publicKey));
 const corrupt=workerFixture();corrupt.time=100300;corrupt.launch.creatorWallet=String(signer(130).publicKey);
 const rejected=await corrupt.worker.tick();assert.equal(corrupt.calls.length,0);assert.equal(rejected.failures.length,1);
});

test('unsupported historical escrow configurations cannot starve a current eligible lock',async()=>{
 const f=workerFixture();f.time=100300;
 const historical=Array.from({length:5},(_,i)=>({mint:String(signer(131+i).publicKey),creatorWallet:String(f.creator),cluster:'devnet',onchainVerified:true,
  developerTokenLock:{verified:true,programId:DEVELOPER_TOKEN_LOCK_PROGRAM_ID,amount:'1'}}));
 f.store.state.launches=Object.fromEntries([...historical,f.launch].map(row=>[row.mint,row]));
 for(let tick=0;tick<6;tick++)await f.worker.tick();
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].intent.mint,String(f.mint));
});
