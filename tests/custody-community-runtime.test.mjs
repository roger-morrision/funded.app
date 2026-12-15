import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotCustodySourceRequest} from '../server/devnet-generation-custody-source.mjs';
import {custodyNativeCommunityFixture} from './helpers/custody-native-community-fixture.mjs';
import {requireCommunityCustodyPolicy} from '../server/custody-native-community-adapter.mjs';
import {CONFIGURED_DEVNET_PROGRAM} from '../configured-devnet-program.js';

test('private community source accepts only the four pinned phases and exact original source shape',()=>{
 const f=custodyNativeCommunityFixture(),mint=f.record.mint;
 const input={operation:'custody-sign',source:{kind:'protected-v3-launch',mint},family:'community',phase:'open',
  intentId:'community:v1:'+'a'.repeat(64),intentHash:'a'.repeat(64),messageHash:'b'.repeat(64),
  reservationId:'c'.repeat(64),quoteHash:'d'.repeat(64),signerPublicKey:f.record.authority};
 for(const phase of ['approve','open','deliver','close']){
  const request={...input,phase};
  assert.deepEqual(snapshotCustodySourceRequest(request),request);
  const {signerPublicKey,...send}=request;
  assert.equal(snapshotCustodySourceRequest({...send,operation:'custody-send',wireHash:'e'.repeat(64)}).phase,phase);
 }
 for(const change of [{family:'reward'},{phase:'release'},{phase:'vault'},{source:{kind:'protected-v3-launch-setup',mint}},
  {operation:'community'},{recipient:mint},{wireHash:'e'.repeat(64)}])assert.throws(()=>snapshotCustodySourceRequest({...input,...change}));
});

test('an owner reference by itself never enables private community approval',()=>{
 const env={FUNDED_COMMUNITY_AUTO_DELIVERY_ENABLED:'true',FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'/synthetic/owner'};
 const deployment={...CONFIGURED_DEVNET_PROGRAM,authority:'distinct'};
 const check=env=>requireCommunityCustodyPolicy({env,deployment,kind:'community-approval-v1'});
 assert.throws(()=>check(env),/disabled/i);
 const enabled={...env,FUNDED_COMMUNITY_APP_OWNER_APPROVAL_ENABLED:'true'};
 assert.equal(check(enabled),CONFIGURED_DEVNET_PROGRAM.upgradeAuthority);
 assert.throws(()=>check({...enabled,FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'',FUNDED_ADMIN_OPERATIONS_SIGNER_FILE:'/synthetic/admin'}),/reference/i);
});

test('community driver reconciles a retained accepted delivery before new work and never redispatches a pending transport',async()=>{
 const {advanceCommunityAction}=await import('../server/custody-community-runtime.mjs');
 const bank=custodyNativeCommunityFixture(),mint=bank.record.mint,recipient=String(bank.recipient);
 const channel={kind:'community-delivery-v1',inputs:{mint,recipient}};
 const calls=[],id={kind:channel.kind,phase:'deliver',preparationId:'1'.repeat(64),messageHash:'2'.repeat(64),
  intentHash:'3'.repeat(64),intentId:'community:v1:'+'3'.repeat(64),walletSigners:[],financialAdmission:false};
 const execution={inspectCommunityIdentity:async input=>{assert.deepEqual(input,channel);calls.push('inspect');return id;},
  prepare:async()=>assert.fail('retained delivery must not be replaced'),execute:async()=>assert.fail('pending transport must not be repeated'),
  recover:async target=>{calls.push('recover');assert.deepEqual(target,{schemaVersion:1,preparationId:id.preparationId});
   return {...id,family:'community',terminalOutcome:null,originalArchived:true,transportState:'reserved'};}};
 assert.equal(await advanceCommunityAction({execution,...channel,recoveryOnly:true}),'pending');
 assert.deepEqual(calls,['inspect','recover']);
 execution.recover=async()=>({...id,family:'community',terminalOutcome:'succeeded',originalArchived:true,transportState:'reserved'});
 assert.equal(await advanceCommunityAction({execution,...channel,recoveryOnly:true}),'succeeded');
 execution.recover=async()=>({...id,family:'community',messageHash:'4'.repeat(64),terminalOutcome:'succeeded'});
 await assert.rejects(advanceCommunityAction({execution,...channel,recoveryOnly:true}));
 execution.inspectCommunityIdentity=async()=>null;
 assert.equal(await advanceCommunityAction({execution,...channel,recoveryOnly:true}),'absent');
});

test('migration capture accepts only canonical mint and signed migration identity and refuses unowned capture',async()=>{
 const {communityCaptureInput}=await import('../server/custody-community-runtime.mjs');
 const {captureManagedCommunityMigration}=await import('../server/community-claim-service.mjs');
 const f=custodyNativeCommunityFixture(),input={mint:f.record.mint,migrationSignature:f.record.migrationSignature};
 assert.deepEqual(communityCaptureInput(input),input);
 for(const change of [{amount:'1'},{creator:f.record.creator},{root:f.record.manifest.root},{migrationSignature:'fake'},
  {eligibilityMint:f.record.eligibilityMint},{migrationSignature:'1'+input.migrationSignature}])assert.throws(()=>communityCaptureInput({...input,...change}));
 await assert.rejects(captureManagedCommunityMigration({generation:{},store:{},...input}),/actual private devnet generation/i);
});

test('public capture summary is pinned to the saved migration identity with no hidden wire or extra fields',async()=>{
 const {verifyCommunityCaptureSummary}=await import('../server/custody-resident-client.mjs');
 const {record}=custodyNativeCommunityFixture();
 const summary={mint:record.mint,migrationSignature:record.migrationSignature,snapshotBasis:'pump-migration',
  drop:record.manifest.drop,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,migrationSlot:record.snapshot.slot,
  recipients:record.manifest.leaves.length,totalAmount:record.reservedBaseUnits,status:'prepared',financialAdmission:false};
 assert.deepEqual(verifyCommunityCaptureSummary(summary,record),summary);
 for(const mutation of [{root:'0'.repeat(64)},{mint:record.creator},{totalAmount:'1'},{walletSigners:[]},
  {migrationSignature:'fake'},{financialAdmission:true},{snapshotBasis:'devnet-qa-cutoff'}])
  assert.throws(()=>verifyCommunityCaptureSummary({...summary,...mutation},record));
});
test('selected community reads refuse unowned generations before any legacy authority lookup or current eligibility fallback',async()=>{
 const {createCommunityClaimRuntime}=await import('../server/community-claim-runtime.mjs');
 const {record}=custodyNativeCommunityFixture();
 let reads=0;
 const unavailable=()=>{reads++;throw Error('legacy lookup attempted');};
 const lookup=createCommunityClaimRuntime({generation:{},store:{readLaunch:unavailable},automaticRewardStore:{read:unavailable},
  solanaCluster:'devnet',getPrimaryRich:unavailable,v3AuthorityKeypair:unavailable});
 await assert.rejects(lookup(record.mint),/actual private devnet generation/i);
 assert.equal(reads,0);
});

test('selected community reserves refuse replacement receipts before accepting input or charging an RPC',async()=>{
 const {createAirdropsRoutes}=await import('../server/routes/airdrops.mjs');
 const response={},unavailable=()=>assert.fail('selected reserve must not be rewritten by a legacy receipt');
 const {handle}=createAirdropsRoutes({generation:{},solanaCluster:'devnet',body:unavailable,store:{chargeRpcRate:unavailable},
  v3AuthorityKeypair:unavailable,clientKey:unavailable,respond:(res,status,data)=>Object.assign(res,{status,data})});
 assert.equal(await handle({method:'POST'},response,new URL('https://example.invalid/api/airdrops/reserves/receipt')),true);
 assert.equal(response.status,503);
 assert.equal(response.data.financialAdmission,false);
});

test('community restart distinguishes an unsent opening from ambiguous transport without creating a replacement',async()=>{
 const {advanceCommunityAction}=await import('../server/custody-community-runtime.mjs');
 const {record:{mint}}=custodyNativeCommunityFixture();
 for(const [phase,kind] of [['open','community-open-v1'],['approve','community-approval-v1']]){
  const id={kind,phase,preparationId:'a'.repeat(64),messageHash:'b'.repeat(64),intentHash:'c'.repeat(64),
   intentId:'community:v1:'+'c'.repeat(64),walletSigners:[],financialAdmission:false};
  const saved={...id,family:'community',originalArchived:false,terminalOutcome:null,transportState:null};
  let uninvoked=false;
  const calls=[],expected={schemaVersion:1,preparationId:id.preparationId};
  const execution={inspectCommunityIdentity:async()=>id,prepare:()=>assert.fail('must not prepare a replacement'),
   communityUninvoked:async target=>{assert.deepEqual(target,expected);return uninvoked;},
   recover:async target=>{assert.deepEqual(target,expected);calls.push('recover');return saved;},
   execute:async target=>{assert.deepEqual(target,expected);calls.push('execute');return {...saved,originalArchived:true,terminalOutcome:'succeeded'};}};
  const action={execution,kind,inputs:{mint}};
  // A signer may be active even when the status has no archived original.
  assert.equal(await advanceCommunityAction({...action,recoveryOnly:true}),'pending');
  assert.equal(await advanceCommunityAction(action),'pending');
  uninvoked=true;
  saved.originalArchived=true;
  assert.equal(await advanceCommunityAction(action),'pending');
  assert.deepEqual(calls,['recover','recover','recover']);
  calls.length=0;
  saved.originalArchived=false;
  assert.equal(await advanceCommunityAction({...action,recoveryOnly:true}),'unsent');
  assert.deepEqual(calls,['recover']);
  assert.equal(await advanceCommunityAction(action),'succeeded');
  assert.deepEqual(calls,['recover','recover','execute']);
  saved.transportState='reserved';
  assert.equal(await advanceCommunityAction({...action,recoveryOnly:true}),'pending');
  assert.equal(await advanceCommunityAction(action),'pending');
  assert.equal(calls.filter(c=>c==='execute').length,1);
 }
});

test('community signer re-entry requires an explicit unused journal marker and rejects legacy, active or late originals',async()=>{
 const {communitySignerUninvoked}=await import('../server/custody-reservation-journal.mjs');
 const hash='a'.repeat(64);
 const row={request:{family:'community'},messageHash:hash,signing:{consumed:true,messageHash:hash},
   revision:1,signerInvocations:[],walletContributions:[],requiredSigners:['one']};
 assert.equal(communitySignerUninvoked(row),true);
 const {signerInvocations,...legacy}=row;
 assert.equal(communitySignerUninvoked(legacy),false);
 for(const mutation of [{revision:2},{signerInvocations:[{publicKey:'one'}]},{contributions:[{}]},
  {original:{wireHash:hash}},{transport:{status:'reserved'}},{terminal:{outcome:'succeeded'}},
  {signing:{consumed:true,messageHash:'b'.repeat(64)}},{request:{family:'reward'}},{requiredSigners:[]}]){
  assert.equal(communitySignerUninvoked({...row,...mutation}),false);
 }
});

test('expired community pass allows exclusive close after a finalized failed delivery but holds ambiguous transport',async()=>{
 const {advanceCommunityLeaves}=await import('../server/custody-community-runtime.mjs');
 const {record}=custodyNativeCommunityFixture();
 for(const status of ['failed','pending']){
  const calls=[],progress=async(phase,recipient,recoveryOnly=false)=>{
   calls.push(phase);
   if(phase==='close'){assert.equal(status,'failed');return 'succeeded';}
   assert.equal(recoveryOnly,true);assert.equal(recipient,record.manifest.leaves[0].recipient);return status;
  };
  const manifest={...record.manifest,expiresAt:1};
  assert.equal(await advanceCommunityLeaves({manifest,mint:record.mint,progress,cursors:new Map(),closed:()=>false}),
    status==='failed'?'closed':'pending');
  assert.deepEqual(calls,status==='failed'?['deliver','close']:['deliver']);
 }
});

test('batched migration discovery reaches a fresh mint while another delivery remains unresolved across advancing heads',async()=>{
 const {createCommunityPasses}=await import('../server/custody-community-runtime.mjs');
 const {migrationBank}=await import('./helpers/custody-community-runtime-fixture.mjs');
 const {Keypair}=await import('@solana/web3.js');
 const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),mint=pair(90),target=String(mint.publicKey);
 const existing=String(pair(91).publicKey),launches=Array.from({length:31},(_,i)=>String(pair(i+110).publicKey));
 const f={input:{mint,creator:pair(31)},policy:{generation:{deployment:CONFIGURED_DEVNET_PROGRAM}},
  store:{read:async()=>({launches:{[target]:{signature:'launch'}}})},transactions:new Map([['launch',{blockTime:1800000000}]]),
  connection:{},clock:{slot:1000},accounts:new Map()};
 const signature=await migrationBank(f),slot=f.clock.slot,tx=f.transactions.get(signature);
 const original=f.connection.getMultipleAccountsInfoAndContext;
 let block,release,reads=0,advances=0,head=slot-10;
 const slow=new Promise(resolve=>{release=resolve;});
 const blocked=new Promise(resolve=>{block=resolve;});
 f.connection.getMultipleAccountsInfoAndContext=async(keys,config)=>{
  // The mock capture below deliberately leaves the ledger unchanged. Only
  // after the late-window probe may discovery retire the old pool.
  reads++;assert.equal(keys.length,reads<=3?32:31);assert.equal(config.commitment,'finalized');
  const batch=await original(keys);
  return {context:{slot:head},value:head>=slot?batch.value:keys.map(()=>null)};
 };
 f.connection.getTransaction=async s=>{assert.equal(s,signature);return tx;};
 const calls=[];
 const passes=createCommunityPasses({connection:f.connection,closed:()=>false,
  load:async()=>({mints:[existing,...launches,target],drops:{[existing]:{openingSignature:'saved'}}}),
  advance:async m=>{assert.equal(m,existing);advances++;block();await slow;return 'closed';},
  capture:async input=>{calls.push(input);}});
 try{
  const first=passes.tick(),initial=passes.discover();
  await blocked;
  await initial;
  assert.equal(reads,1);
  head=slot+40;
  const second=passes.tick(),overlap=passes.tick();
  await passes.discover();
  assert.deepEqual(calls,[{mint:target,migrationSignature:signature}]);
  assert.equal(reads,2);assert.equal(advances,1);
  head=slot+300;
  assert.deepEqual((await passes.discover()).missedWindow,[target]);
  assert.equal(calls.length,1);
  release();
  await Promise.all([first,second,overlap]);
  await passes.tick();
  assert.equal(advances,1);
 }finally{release();await passes.drain();}
});

async function existingPoolBank(){
 const {Keypair}=await import('@solana/web3.js');
 const {PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda}=await import('@pump-fun/pump-swap-sdk');
 const {NATIVE_MINT}=await import('@solana/spl-token');
 const {migrationBank}=await import('./helpers/custody-community-runtime-fixture.mjs');
 const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
 const keys=Array.from({length:32},(_,i)=>pair(110+i)).sort((a,b)=>String(a.publicKey)<String(b.publicKey)?-1:1);
 const mint=keys.at(-1),mints=keys.map(k=>String(k.publicKey)),target=mints.at(-1);
 const pool=canonicalPumpPoolPda(mint.publicKey,NATIVE_MINT);
 const f={input:{mint,creator:pair(31)},policy:{generation:{deployment:CONFIGURED_DEVNET_PROGRAM}},
  store:{read:async()=>({launches:{[target]:{signature:'launch'}}})},transactions:new Map([['launch',{blockTime:1800000000}]]),
  connection:{},clock:{slot:900},accounts:new Map()};
 const signature=await migrationBank(f),tx=f.transactions.get(signature);
 let head=1000;
 const reads=[],captures=[],drops={};
 f.connection.getMultipleAccountsInfoAndContext=async keys=>({context:{slot:head},value:keys.map(()=>({owner:PUMP_AMM_PROGRAM_ID}))});
 f.connection.getSignaturesForAddress=async(key,options,commitment)=>{
  reads.push({pool:String(key),limit:options.limit,head});
  assert.equal(commitment,'finalized');
  return key.equals(pool)?[{signature,slot:1000,err:null}]:[{signature:'historical',slot:200,err:null}];
 };
 f.connection.getTransaction=async s=>{assert.equal(s,signature);return tx;};
 const {createCommunityPasses}=await import('../server/custody-community-runtime.mjs');
 const passes=createCommunityPasses({connection:f.connection,closed:()=>false,load:async()=>({mints,drops}),
  advance:async()=>assert.fail('discovery must not deliver'),capture:async input=>{captures.push(input);drops[input.mint]={};}});
 return {connection:f.connection,passes,mints,target,pool,signature,reads,captures,at:slot=>{head=slot;}};
}

test('restart probes all 32 existing pools before heavy work so the sorted-last recent migration survives advancing heads',async()=>{
 const f=await existingPoolBank();
 for(let head=1000;head<=1342;head+=38){f.at(head);await f.passes.discover();}
 assert.deepEqual(f.captures,[{mint:f.target,migrationSignature:f.signature}]);
 assert.equal(new Set(f.reads.filter(r=>r.head===1000&&r.limit===1).map(r=>r.pool)).size,32);
 assert.deepEqual(f.reads.filter(r=>r.limit!==1),[{pool:String(f.pool),limit:100,head:1000}]);
});

test('a failed freshness probe stays queued past first sight and reports a missed migration window explicitly once',async()=>{
 const f=await existingPoolBank(),read=f.connection.getSignaturesForAddress;
 let unavailable=true,attempts=0;
 f.connection.getSignaturesForAddress=async(key,...args)=>{
  if(key.equals(f.pool)){attempts++;if(unavailable)throw Error('synthetic history unavailable');}
  return read(key,...args);
 };
 await f.passes.discover();
 f.at(1266);unavailable=false;
 const late=await f.passes.discover();
 assert.equal(attempts,2);
 assert.deepEqual(late.missedWindow,[f.target]);
 assert.equal(late.failed,1);
 assert.deepEqual(f.captures,[]);
 assert.deepEqual(await f.passes.discover(),{pending:0,failed:0});
});
