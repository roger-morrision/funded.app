import test from 'node:test';
import assert from 'node:assert/strict';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {buildPairedClaimTransaction,pairedClaimDigest,requirePairedClaimIntent} from '../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../server/paired-claim-costs.mjs';
const protocol=()=>import('../server/custody-paired-public-protocol.mjs');

async function example(kind='creator',token2022=false){
 const f=await pairedClaimFixture({kind,token2022}),{intent:i,before,phase}=f;
 const tx=buildPairedClaimTransaction({intent:i,before,phase}),costs=quotePairedClaimCosts({intent:i,before,phase});
 const descriptor={generationId:i.generationId,generationIdentityDigest:'c'.repeat(64)};
 const original={preparationId:'a'.repeat(64),intentId:requirePairedClaimIntent(i).intentHash,messageHash:pairedClaimDigest(tx.serializeMessage())};
 const scope={schemaVersion:1,...descriptor,mint:i.mint,kind,wallet:i.wallet,expiresAt:Date.now()+60000,original:null};
 const item={schemaVersion:1,...original,kind,wallet:i.wallet,mint:i.mint,level:i.level,quoteMint:i.quoteMint,tokenProgram:i.tokenProgram,
  decimals:i.decimals,intendedAmountUnits:i.amountUnits,networkFeeLamports:costs.networkFeeLamports,maximumWalletDebitLamports:costs.maximumWalletDebitLamports,
  blockhash:before.blockhash,lastValidBlockHeight:before.lastValidBlockHeight,status:'awaiting-wallet-signature',
  unsignedTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64'),financialAdmission:false};
 tx.partialSign(f.keys.wallet);
 const walletTransactionBase64=tx.serialize({requireAllSignatures:false}).toString('base64');
 return{f,item,scope,original,descriptor,walletTransactionBase64};
}
test('paired public requests admit only typed selectors or a single exact original and wallet-only bytes',async()=>{
 const {pairedPublicRequest}=await protocol(),{scope,original,walletTransactionBase64}=await example();
 const prepare={schemaVersion:1,action:'prepare'},execute={schemaVersion:1,action:'execute',generationId:scope.generationId,...original};
 for(const value of [prepare,execute,{...execute,action:'recover'},{...execute,action:'submit-wallet',walletTransactionBase64}])
  assert.deepEqual(pairedPublicRequest(value),value);
 for(const value of [{},null,[],{...prepare,amountUnits:'0'},{...prepare,wallet:scope.wallet},{...prepare,kind:'x'},
  {...prepare,action:'sign'},{...execute,preparationId:null},{...execute,walletTransactionBase64},{...execute,action:'submit-wallet'},
  {...execute,action:'submit-wallet',walletTransactionBase64:'x'.repeat(1645)},{...execute,signer:true},{...execute,recoveryOnly:true}])
  assert.throws(()=>pairedPublicRequest(value));
});
test('paired private inspection pins the typed wallet session and generation without accepting X or caller scope changes',async()=>{
 const {pairedInspectionScope}=await protocol(),{scope,descriptor,original}=await example('referral');
 for(const input of [scope,{...scope,original}])assert.deepEqual(pairedInspectionScope(input,descriptor),input);
 for(const changed of [{expiresAt:0},{generationId:'foreign'},{generationIdentityDigest:'d'.repeat(64)},{wallet:'bad'},
  {kind:'x'},{original:{}},{original:{...original,amountUnits:'5'}},{original:{...original,messageHash:null}},{sourceHash:'e'.repeat(64)}])
  assert.throws(()=>pairedInspectionScope({...scope,...changed},descriptor));
});
test('paired private prompts pin generation, token terms, signer order, lifetime and exact wallet-only signatures',async()=>{
 const {pairedPromptResponse,pairedWalletWire}=await protocol();
 for(const [kind,token2022]of [['creator',false],['referral',true]]){
  const {scope,item,f,walletTransactionBase64}=await example(kind,token2022),authority=f.intent.authority;
  const response={schemaVersion:1,generationId:scope.generationId,results:[item],financialAdmission:false};
  assert.deepEqual(pairedPromptResponse(response,scope,authority),response);
  assert.equal(pairedWalletWire(walletTransactionBase64,item,authority),walletTransactionBase64);
  for(const patch of [{messageHash:'f'.repeat(64)},{wallet:authority},{mint:item.quoteMint},{kind:'x'},{tokenProgram:authority},{level:9},
   {blockhash:item.mint},{lastValidBlockHeight:0},{intendedAmountUnits:'0'},{maximumWalletDebitLamports:'0'},
   {unsignedTransactionBase64:walletTransactionBase64},{financialAdmission:true},{secret:'redacted'}])
   assert.throws(()=>pairedPromptResponse({...response,results:[{...item,...patch}]},scope,authority));
  assert.throws(()=>pairedPromptResponse({...response,generationId:'other'},scope,authority));
  assert.throws(()=>pairedPromptResponse({...response,results:[item,item]},scope,authority));
  assert.throws(()=>pairedPromptResponse(response,scope,item.wallet));
  for(const wire of [item.unsignedTransactionBase64,f.original.transactionBase64])assert.throws(()=>pairedWalletWire(wire,item,authority));
  assert.throws(()=>pairedWalletWire(walletTransactionBase64,{...item,messageHash:'b'.repeat(64)},authority));
 }
});
test('paired inspection binds every original to this session and redacts all archive and signer state',async()=>{
 const {pairedInspectionResponse}=await protocol(),{scope,original,item}=await example('referral');
 const {blockhash,lastValidBlockHeight,unsignedTransactionBase64,maximumWalletDebitLamports,...details}=item;
 const saved={...details,status:'wallet-archived'},target={...scope,original};
 const reply={schemaVersion:1,generationId:scope.generationId,generationIdentityDigest:scope.generationIdentityDigest,
  results:[saved],originalOnly:true,financialAdmission:false};
 assert.deepEqual(pairedInspectionResponse(reply,target),reply);
 for(const change of [{wallet:item.mint},{kind:'creator'},{mint:item.wallet},{messageHash:'b'.repeat(64)},{intentId:'3'.repeat(64)},
  {preparationId:null},{unsignedTransactionBase64},{signerInvocations:[]},{status:'paid'},{status:'awaiting-wallet-signature'}])
  assert.throws(()=>pairedInspectionResponse({...reply,results:[{...saved,...change}]},target));
 for(const patch of [{results:[]},{results:[saved,saved]},{generationIdentityDigest:'d'.repeat(64)},{financialAdmission:true}])
  assert.throws(()=>pairedInspectionResponse({...reply,...patch},target));
 const unsealed={...saved,status:'unsealed',preparationId:null};
 assert.deepEqual(pairedInspectionResponse({...reply,results:[unsealed]},scope).results,[unsealed]);
 assert.throws(()=>pairedInspectionResponse({...reply,results:[unsealed]},target));
});
test('paired app binds terminal receipts to the exact original amount, wallet and network fee',async()=>{
 const {pairedActionResponse}=await protocol(),{scope,original,item,f}=await example();
 const target={...scope,original};
 const base={schemaVersion:1,...original,originalOnly:true,financialAdmission:false},signature=f.original.signature;
 const {kind,wallet,mint,level,quoteMint,tokenProgram,decimals}=item;
 const paid={...base,status:'paid',kind,wallet,mint,level,quoteMint,tokenProgram,decimals,signature,amountUnits:item.intendedAmountUnits};
 for(const status of ['prepared','wallet-archived','verification-pending','expired'])assert.equal(pairedActionResponse({...base,status},target,item).status,status);
 assert.deepEqual(pairedActionResponse(paid,target,item),paid);
 for(const patch of [{wallet:mint},{level:2},{amountUnits:'0'},{amountUnits:'1'},{signature:'fake'},{preparationId:'f'.repeat(64)},
  {status:'verification-pending'},{financialAdmission:true},{rawWire:'x'}])assert.throws(()=>pairedActionResponse({...paid,...patch},target,item));
 const failed={...base,status:'failed',quoteMint,tokenProgram,decimals,signature,networkFeeLamports:item.networkFeeLamports,transactionSlot:153};
 assert.deepEqual(pairedActionResponse(failed,target,item),failed);
 for(const patch of [{networkFeeLamports:'-1'},{networkFeeLamports:'1'},{transactionSlot:0},{amountUnits:'1'},{quoteMint:mint}])
  assert.throws(()=>pairedActionResponse({...failed,...patch},target,item));
});
test('paired public preparation checks retained work before quoting and can never trigger execution',async()=>{
 const {pairedNextAction}=await protocol(),{scope,original}=await example();
 const prepare={schemaVersion:1,action:'prepare'};
 for(const status of ['wallet-archived','uninvoked','recovery-only','expired']){
  assert.equal(pairedNextAction(prepare,scope,[{status}]),'inspect');
  assert.equal(pairedNextAction(prepare,scope,[{status:'prepared'},{status}]),'inspect');
 }
 for(const items of [[],[{status:'prepared'}],[{status:'unsealed'}]])assert.equal(pairedNextAction(prepare,scope,items),'prepare');
 assert.throws(()=>pairedNextAction(prepare,{...scope,original},[]));
});
test('paired handoff rejects cross-original requests and limits uncertain executions to original-only recovery',async()=>{
 const {pairedNextAction}=await protocol(),{scope,original}=await example();
 const target={...scope,original},body={schemaVersion:1,generationId:scope.generationId,...original};
 const execute={...body,action:'execute'},recover={...body,action:'recover'};
 for(const status of ['wallet-archived','uninvoked','recovery-only','expired','prepared']){
  const saved=[{...original,status}];
  assert.equal(pairedNextAction(recover,target,saved),'recover');
  if(status==='prepared')assert.throws(()=>pairedNextAction(execute,target,saved));
  else assert.equal(pairedNextAction(execute,target,saved),['wallet-archived','uninvoked'].includes(status)?'execute':'recover');
  assert.throws(()=>pairedNextAction({...execute,messageHash:'c'.repeat(64)},target,saved));
  assert.throws(()=>pairedNextAction({...recover,generationId:'other'},target,saved));
  assert.throws(()=>pairedNextAction(recover,target,[{...original,status,preparationId:'f'.repeat(64)}]));
 }
 assert.throws(()=>pairedNextAction(recover,target,[]));
});
test('paired public app rejects caller-built custody, wallet and session authorities',async()=>{
 const {createCustodyPairedApp,requireCustodyPairedApp}=await import('../server/custody-paired-app.mjs');
 const store={},generation={publicDescriptor:()=>({})},custodyClient={inspectPairedFunding(){},performPairedFunding(){}};
 const walletReferralClient={},referralAuth={requiresWalletReferralIdentity:()=>true,session:async()=>({wallet:'test'})};
 assert.throws(()=>createCustodyPairedApp({store,generation,custodyClient,walletReferralClient,referralAuth}));
 assert.throws(()=>requireCustodyPairedApp({dispatch(){}},{store}));
});
test('selected paired routes cannot install a cloned app facade or expose its fresh methods through receipt-only ownership',async()=>{
 const {createPairedTokenClaimRoutes}=await import('../server/routes/paired-token-claims.mjs');
 const fake={enabled:()=>true,dispatch:()=>assert.fail('An injected dispatcher must not be used.')};
 assert.throws(()=>createPairedTokenClaimRoutes({store:{},pairedApp:fake}));
 assert.throws(()=>createPairedTokenClaimRoutes({store:{},pairedRecovery:fake}));
});
test('paired wallet archive replies retain immutable IDs and cannot report any terminal or substitute original',async()=>{
 const {pairedArchiveResponse}=await protocol(),{scope,original}=await example();
 const target={...scope,original},response={schemaVersion:1,...original,status:'wallet-archived',financialAdmission:false};
 assert.deepEqual(pairedArchiveResponse(response,target),response);
 assert.equal(pairedArchiveResponse({...response,status:'recovery-only',originalOnly:true},target).status,'recovery-only');
 for(const patch of [{status:'recovery-only'},{status:'paid'},{preparationId:'b'.repeat(64)},{intentId:'a'.repeat(64)},{wire:'bytes'}])
  assert.throws(()=>pairedArchiveResponse({...response,...patch},target));
});
test('a delayed paired handoff rejects expired or changed sessions and an injected session capability',async()=>{
 const {requireLivePairedSession,authorizePairedHandoff}=await import('../server/custody-paired-app.mjs');
 const {scope}=await example(),latest={wallet:scope.wallet,expiresAt:scope.expiresAt};
 const delayed=Promise.withResolvers();let posted=false;
 const operation=(async()=>{
  await delayed.promise;
  requireLivePairedSession(scope,latest);posted=true;
 })();
 const {mock}=await import('node:test');
 const now=mock.method(Date,'now',()=>scope.expiresAt);
 try{delayed.resolve();await assert.rejects(operation);assert.equal(posted,false);}finally{now.mock.restore();}
 requireLivePairedSession(scope,latest);
 for(const changed of [null,{...latest,wallet:scope.mint},{...latest,expiresAt:scope.expiresAt+1}])
  assert.throws(()=>requireLivePairedSession(scope,changed));
 await assert.rejects(authorizePairedHandoff(Object.freeze({}),{scope,store:{},generation:{}}));
});
