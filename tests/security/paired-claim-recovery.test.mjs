import test from 'node:test';
import assert from 'node:assert/strict';
import {createPairedTokenClaimRoutes} from '../../server/routes/paired-token-claims.mjs';
const api=await import('../../server/paired-claim-recovery.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
const original={signature:'retained'};
const row={intent:{kind:'x'},phases:{funding:{original,proof:{}}},status:'funded'};

test('paired recovery only selects a retained phase and never substitutes funding for a missing payout',()=>{
 assert.equal(typeof api.pairedReceiptPhase,'function');
 assert.equal(api.pairedReceiptPhase({...row,phases:{funding:{walletApproval:{}}}}),null);
 assert.equal(api.pairedReceiptPhase({...row,phases:{funding:{signing:{},walletApproval:{}}}}),'funding');
 assert.equal(api.pairedReceiptPhase(row),null);
 assert.equal(api.pairedReceiptPhase({...row,phases:{...row.phases,reserve:{original}}}),'reserve');
 assert.equal(api.pairedReceiptPhase({...row,phases:{...row.phases,cycle:{original}}}),'cycle');
 assert.equal(api.pairedReceiptPhase({...row,phases:{...row.phases,payout:{original}}}),'payout');
 for(const kind of ['creator','referral']){
  const funding={intent:{kind},phases:{funding:{original}}};
  assert.equal(api.pairedReceiptPhase(funding),'funding');
  assert.equal(api.pairedReceiptPhase({...funding,status:'paid'}),null);
  assert.equal(api.pairedReceiptPhase({...funding,status:'expired'}),null);
 }
});

test('paired public routes reject injected recovery facades and never call them',()=>{
 let calls=0;
 const fake={listPairedReceipts(){calls++;},recoverPairedReceipt(){calls++;}};
 assert.throws(()=>createPairedTokenClaimRoutes({store:{},pairedRecovery:fake}),/owned.*paired|paired.*owner/i);
 assert.equal(calls,0);
});

test('paired recovery body rejects approval bytes, copied fields and malformed identities',()=>{
 assert.equal(typeof api.pairedReceiptRequest,'function');
 const request={generationId:'generation_A',intentId:'a'.repeat(64),recoveryOnly:true};
 assert.deepEqual(api.pairedReceiptRequest(request),request);
 for(const extra of [{intentId:'short'},{generationId:''},{recoveryOnly:false},{wallet:'foreign'},{phase:'payout'},{approvedTransactions:[]},{transactionBase64:'copy'}])
  assert.throws(()=>api.pairedReceiptRequest({...request,...extra}));
 let calls=0;const getter={...request};Object.defineProperty(getter,'intentId',{get(){calls++;return request.intentId;}});
 assert.throws(()=>api.pairedReceiptRequest(getter));assert.equal(calls,0);
});

test('paired receipt protocol binds the generation, identity, phase status and whole amount on both sides',async()=>{
 const {PublicKey}=await import('@solana/web3.js');
 const key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
 const descriptor={generationId:'generation_A',generationIdentityDigest:'a'.repeat(64)};
 const wallet=[1,2,3,4,5,6,7,8].map(key).find(k=>PublicKey.isOnCurve(k));
 const scope={...descriptor,schemaVersion:1,wallet,xUserId:'123',expiresAt:Date.now()+60000,mint:key(20),kind:'x',sourceHash:'f'.repeat(64),intentId:'c'.repeat(64)};
 assert.deepEqual(api.pairedReceiptScope(scope,descriptor,true),scope);
 for(const extra of [{generationId:'generation_B'},{generationIdentityDigest:'x'},{expiresAt:0},{xUserId:null},{xUserId:'-1'},{kind:'creator'},{phase:'funding'},{wallet:'not-a-wallet'}])
  assert.throws(()=>api.pairedReceiptScope({...scope,...extra},descriptor,true));
 const {expiresAt,sourceHash,...pins}=scope;
 const proof={...pins,originalOnly:true,financialAdmission:false,level:null,decimals:6,quoteMint:key(21),intendedAmountUnits:'100',amountUnits:'100',status:'paid'};
 assert.deepEqual(api.pairedReceiptResponse(proof,scope,true),proof);
 for(const extra of [{wallet:key(8)},{kind:'creator'},{xUserId:'456'},{status:'funded'},{status:'verification-pending'},{amountUnits:'99'},
   {amountUnits:'101'},{amountUnits:'0100'},{generationIdentityDigest:'x'},{intentId:'d'.repeat(64)},{level:1},{originalOnly:false},{signature:'bytes'}])
  assert.throws(()=>api.pairedReceiptResponse({...proof,...extra},scope,true));
});

test('a receipt page has bounded size, sorted unique intent IDs, and a non-repeating cursor',async()=>{
 const {PublicKey}=await import('@solana/web3.js'),key=n=>String(new PublicKey(new Uint8Array(32).fill(n)));
 const scope={schemaVersion:1,generationId:'generation_A',generationIdentityDigest:'e'.repeat(64),wallet:key(1),xUserId:null};
 const receipt={intentId:'a'.repeat(64),mint:key(2),quoteMint:key(3),kind:'creator',level:null,decimals:6,intendedAmountUnits:'1'};
 const page={...scope,originalOnly:true,financialAdmission:false,receipts:[receipt],nextCursor:null};
 assert.deepEqual(api.pairedReceiptResponse(page,scope,false),page);
 for(const receipts of [[receipt,receipt],[{...receipt,kind:'x'}],[{...receipt,intendedAmountUnits:'0'}],
   Array.from({length:11},(_,i)=>({...receipt,intentId:i.toString(16).repeat(64)}))])
  assert.throws(()=>api.pairedReceiptResponse({...page,receipts},scope,false));
 assert.throws(()=>api.pairedReceiptResponse(page,{...scope,cursor:receipt.intentId},false));
 assert.throws(()=>api.pairedReceiptResponse({...page,nextCursor:receipt.intentId},scope,false));
});

test('the app pins its redacted managed launch to the selected generation and deployment without requesting private fields',()=>{
 assert.equal(typeof api.pairedReceiptSource,'function');
 const generation={generationId:'generation_A',generationIdentityDigest:'e'.repeat(64),baselineSlot:12};
 const deployment={programId:'router',authority:'authority'};
 const claim={wallet:'creator',mint:'mint',kind:'creator'};
 const source={key:{kind:'protected-v3-launch',mint:'mint'},binding:{generationId:generation.generationId,generationIdentityDigest:generation.generationIdentityDigest},
  native:{slot:13,signature:'native'},sourceHash:'f'.repeat(64)};
 const launch={mint:'mint',creatorWallet:'creator',cluster:'devnet',signature:'native',pumpFeeRoute:{scope:'per-mint-v3',programId:'router',initialAuthority:'authority'}};
 const check=(record=launch,selected=source,request=claim)=>api.pairedReceiptSource({launches:{mint:record},devnetGenerationSources:{'protected-v3-launch:mint':selected}},generation,deployment,request);
 assert.equal(check(),source.sourceHash);
 for(const extra of [{sourceHash:'bad'},{binding:{...source.binding,generationId:'other'}},{native:{slot:12,signature:'native'}},{key:{...source.key,mint:'other'}}])
  assert.throws(()=>check(launch,{...source,...extra}));
 for(const extra of [{creatorWallet:'other'},{signature:'other'},{mint:'other'},{pumpFeeRoute:{...launch.pumpFeeRoute,initialAuthority:'other'}}])
  assert.throws(()=>check({...launch,...extra}));
 assert.throws(()=>check({...launch,xUserId:'other'},source,{...claim,kind:'x',xUserId:'123'}));
});
